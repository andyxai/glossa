use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AvailablePackage {
    id: String,
    name: &'static str,
    lang: &'static str,
    version: String,
    bytes: u64,
}

#[cfg(feature = "ai")]
mod install {
    use super::AvailablePackage;
    use crate::{db, dict, AppState};
    use flate2::read::GzDecoder;
    use serde::Deserialize;
    use sha2::{Digest, Sha256};
    use std::io::{Read, Seek, Write};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex, OnceLock};
    use std::time::Duration;
    use tauri::{Emitter, Manager};
    use url::Url;

    const CATALOG: &str = include_str!(concat!(env!("OUT_DIR"), "/dictionary-catalog.json"));
    const NETWORK: &str = "dictionary-package-network";
    const INVALID: &str = "dictionary-package-invalid";
    const STORAGE: &str = "dictionary-package-storage";
    const CANCELED: &str = "dictionary-package-canceled";

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Catalog {
        format_version: u32,
        packages: Vec<Package>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Package {
        id: String,
        version: String,
        url: String,
        bytes: u64,
        sha256: String,
        sqlite_bytes: u64,
        sqlite_sha256: String,
    }

    impl Package {
        fn spec(&self) -> Option<&'static dict::BuiltinSpec> {
            dict::BUILTINS
                .iter()
                .find(|spec| spec.file.strip_suffix(".sqlite3") == Some(self.id.as_str()))
        }

        fn record_id(&self) -> String {
            format!("download.{}", self.id)
        }

        fn filename(&self) -> String {
            format!("{}-{}.sqlite3", self.record_id(), self.sqlite_sha256)
        }

        fn valid(&self) -> bool {
            self.spec().is_some()
                && self.version.split('.').count() == 3
                && self
                    .version
                    .split('.')
                    .all(|part| part.parse::<u32>().is_ok())
                && Url::parse(&self.url).is_ok_and(|url| valid_url(&url))
                && (1..=64 * 1024 * 1024).contains(&self.bytes)
                && (1..=160 * 1024 * 1024).contains(&self.sqlite_bytes)
                && [&self.sha256, &self.sqlite_sha256].iter().all(|digest| {
                    digest.len() == 64 && digest.bytes().all(|byte| byte.is_ascii_hexdigit())
                })
        }
    }

    fn valid_url(url: &Url) -> bool {
        url.username().is_empty()
            && url.password().is_none()
            && (url.scheme() == "https"
                || (cfg!(debug_assertions)
                    && url.scheme() == "http"
                    && url.host_str() == Some("127.0.0.1")))
    }

    fn packages() -> &'static [Package] {
        static PACKAGES: OnceLock<Vec<Package>> = OnceLock::new();
        PACKAGES.get_or_init(|| {
            serde_json::from_str::<Catalog>(CATALOG)
                .ok()
                .filter(|catalog| catalog.format_version == 1)
                .map(|catalog| {
                    catalog
                        .packages
                        .into_iter()
                        .filter(Package::valid)
                        .collect()
                })
                .unwrap_or_default()
        })
    }

    pub(crate) fn available(state: &AppState) -> Result<Vec<AvailablePackage>, String> {
        let conn = state.db.lock().map_err(|_| STORAGE.to_string())?;
        let rows = db::list_dictionaries(&conn).map_err(|_| STORAGE.to_string())?;
        Ok(packages()
            .iter()
            .filter_map(|package| {
                let spec = package.spec()?;
                let filename = package.filename();
                let already_present = rows.iter().any(|row| {
                    (row.builtin && row.id == spec.id)
                        || (row.id == package.record_id()
                            && row.path == filename
                            && state.data_dir.join("dicts").join(&filename).is_file())
                });
                (!already_present).then(|| AvailablePackage {
                    id: package.id.clone(),
                    name: spec.name,
                    lang: spec.lang,
                    version: package.version.clone(),
                    bytes: package.bytes,
                })
            })
            .collect())
    }

    #[derive(Default)]
    pub(crate) struct Downloads(Mutex<Option<(String, Arc<AtomicBool>)>>);

    struct Job<'a> {
        downloads: &'a Downloads,
        canceled: Arc<AtomicBool>,
    }

    impl Drop for Job<'_> {
        fn drop(&mut self) {
            if let Ok(mut active) = self.downloads.0.lock() {
                *active = None;
            }
        }
    }

    impl Downloads {
        fn start(&self, id: &str) -> Result<Job<'_>, &'static str> {
            let mut active = self.0.lock().map_err(|_| STORAGE)?;
            if active.is_some() {
                return Err("dictionary-package-busy");
            }
            let canceled = Arc::new(AtomicBool::new(false));
            *active = Some((id.into(), Arc::clone(&canceled)));
            Ok(Job {
                downloads: self,
                canceled,
            })
        }

        pub(crate) fn cancel(&self, id: &str) -> bool {
            self.0
                .lock()
                .ok()
                .and_then(|active| {
                    active
                        .as_ref()
                        .filter(|(key, _)| key == id)
                        .map(|(_, canceled)| {
                            canceled.store(true, Ordering::Relaxed);
                        })
                })
                .is_some()
        }
    }

    fn checked_copy(
        mut source: impl Read,
        mut output: impl Write,
        bytes: u64,
        digest: &str,
        canceled: &AtomicBool,
        read_error: &'static str,
        mut progress: impl FnMut(u64),
    ) -> Result<(), &'static str> {
        let mut hash = Sha256::new();
        let mut received = 0;
        let mut buffer = [0; 32 * 1024];
        loop {
            if canceled.load(Ordering::Relaxed) {
                return Err(CANCELED);
            }
            let count = source.read(&mut buffer).map_err(|_| read_error)?;
            if count == 0 {
                break;
            }
            received += count as u64;
            if received > bytes {
                return Err(INVALID);
            }
            hash.update(&buffer[..count]);
            output.write_all(&buffer[..count]).map_err(|_| STORAGE)?;
            progress(received);
        }
        if received != bytes || !hex::encode(hash.finalize()).eq_ignore_ascii_case(digest) {
            return Err(INVALID);
        }
        Ok(())
    }

    pub(crate) fn install(app: &tauri::AppHandle, id: &str) -> Result<(), &'static str> {
        let package = packages()
            .iter()
            .find(|item| item.id == id)
            .ok_or("dictionary-package-unavailable")?;
        let spec = package.spec().ok_or(INVALID)?;
        let downloads = app.state::<Downloads>();
        let job = downloads.start(id)?;
        let state = app.state::<AppState>();
        if !available(&state)
            .map_err(|_| STORAGE)?
            .iter()
            .any(|item| item.id == id)
        {
            return Ok(());
        }
        let directory = state.data_dir.join("dicts");
        let mut archive = tempfile::tempfile_in(&directory).map_err(|_| STORAGE)?;
        let mut database = tempfile::NamedTempFile::new_in(&directory).map_err(|_| STORAGE)?;
        let client = reqwest::blocking::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(90))
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() >= 5 || !valid_url(attempt.url()) {
                    attempt.error("invalid dictionary download redirect")
                } else {
                    attempt.follow()
                }
            }))
            .build()
            .map_err(|_| NETWORK)?;
        let response = client
            .get(package.url.as_str())
            .send()
            .and_then(|response| response.error_for_status())
            .map_err(|_| {
                if job.canceled.load(Ordering::Relaxed) {
                    CANCELED
                } else {
                    NETWORK
                }
            })?;
        if response
            .content_length()
            .is_some_and(|length| length != package.bytes)
        {
            return Err(INVALID);
        }
        let mut previous = 0;
        checked_copy(
            response,
            &mut archive,
            package.bytes,
            &package.sha256,
            &job.canceled,
            NETWORK,
            |received| {
                let percent = received * 100 / package.bytes;
                if percent > previous {
                    previous = percent;
                    let _ = app.emit("dictionary-package-progress", (id, percent));
                }
            },
        )?;
        archive.rewind().map_err(|_| STORAGE)?;
        checked_copy(
            GzDecoder::new(archive),
            &mut database,
            package.sqlite_bytes,
            &package.sqlite_sha256,
            &job.canceled,
            INVALID,
            |_| {},
        )?;
        database.as_file().sync_all().map_err(|_| STORAGE)?;
        let entries = {
            let sqlite = rusqlite::Connection::open_with_flags(
                database.path(),
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
            )
            .map_err(|_| INVALID)?;
            sqlite
                .execute_batch("PRAGMA trusted_schema=OFF")
                .map_err(|_| INVALID)?;
            let integrity: String = sqlite
                .query_row("PRAGMA quick_check", [], |row| row.get(0))
                .map_err(|_| INVALID)?;
            let entries: i64 = sqlite
                .query_row("SELECT count(*) FROM entries", [], |row| row.get(0))
                .map_err(|_| INVALID)?;
            if integrity != "ok" || entries == 0 {
                return Err(INVALID);
            }
            entries
        };
        if job.canceled.load(Ordering::Relaxed) {
            return Err(CANCELED);
        }

        let conn = state.db.lock().map_err(|_| STORAGE)?;
        let record_id = package.record_id();
        let old = db::get_dictionary(&conn, &record_id).map_err(|_| STORAGE)?;
        let filename = package.filename();
        let final_path = directory.join(&filename);
        database.persist(&final_path).map_err(|_| STORAGE)?;
        if db::install_downloaded_dictionary(
            &conn,
            &record_id,
            spec.name,
            spec.source,
            spec.lang,
            entries,
            &filename,
        )
        .is_err()
        {
            if old.as_ref().is_none_or(|item| item.path != filename) {
                let _ = std::fs::remove_file(&final_path);
            }
            return Err(STORAGE);
        }
        if let Some(old) = old
            .filter(|item| item.path != filename && crate::book_files::safe_file_name(&item.path))
        {
            let _ = std::fs::remove_file(directory.join(old.path));
        }
        Ok(())
    }
}

#[cfg(feature = "ai")]
pub(crate) use install::{available, install, Downloads};
