use super::*;
use std::sync::{Arc, Mutex};

struct Sandbox(PathBuf);

impl Sandbox {
    fn new() -> Self {
        let sequence = STAGING_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "glossa-import-test-{}-{}-{sequence}",
            std::process::id(),
            now_millis()
        ));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn library_file_validation_supports_native_formats_and_rejects_path_escape() {
    for extension in [
        "epub", "pdf", "txt", "mobi", "azw", "azw3", "fb2", "fbz", "cbz",
    ] {
        assert!(validate_file_name(&format!("book-id.{extension}"), "book-id").is_ok());
    }
    for name in [
        "other.txt",
        "book-id.exe",
        "book-id../secret.txt",
        "book-id.txt/../secret",
    ] {
        assert!(validate_file_name(name, "book-id").is_err());
    }
}

#[test]
fn staging_paths_are_unique_and_owned_until_ingestion() {
    let sandbox = Sandbox::new();
    let source = sandbox.0.join("source.txt");
    fs::write(&source, b"original").unwrap();
    let first = copy_to_staging(&source, &sandbox.0, "txt").unwrap();
    let second = copy_to_staging(&source, &sandbox.0, "txt").unwrap();
    assert_ne!(first.0, second.0);
    assert_eq!(fs::read(&first.0).unwrap(), b"original");
    let first_path = first.0.clone();
    let second_path = second.0.clone();
    drop(first);
    assert!(!first_path.exists());
    assert!(second_path.exists());
    drop(second);
    assert!(!second_path.exists());
    assert_eq!(fs::read(source).unwrap(), b"original");
}

#[test]
fn failed_copy_does_not_leave_a_partial_import() {
    let sandbox = Sandbox::new();
    let source = sandbox.0.join("a-directory");
    fs::create_dir(&source).unwrap();
    assert!(copy_to_staging(&source, &sandbox.0, "txt").is_err());
    assert_eq!(fs::read_dir(&sandbox.0).unwrap().count(), 1);
}

#[test]
fn concurrent_duplicate_imports_create_one_book_and_no_staging_files() {
    let sandbox = Sandbox::new();
    let books = sandbox.0.join("books");
    let covers = sandbox.0.join("covers");
    fs::create_dir_all(&books).unwrap();
    fs::create_dir_all(&covers).unwrap();
    let source = sandbox.0.join("source.txt");
    fs::write(&source, "同一份原文\n").unwrap();
    let db_path = sandbox.0.join("glossa.sqlite3");
    let state = Arc::new(AppState {
        db: Mutex::new(db::open(&db_path).unwrap()),
        db_path,
        data_dir: sandbox.0.clone(),
        books_dir: books.clone(),
        covers_dir: covers,
        resource_dir: sandbox.0.clone(),
        plugin_storage: Mutex::new(()),
        plugin_data_gate: std::sync::RwLock::new(()),
    });
    let import = || {
        let state = state.clone();
        let source = source.clone();
        std::thread::spawn(move || import_book_path(&state, source.to_str().unwrap()).unwrap())
    };
    let first = import();
    let second = import();
    assert_eq!(first.join().unwrap().id, second.join().unwrap().id);
    assert_eq!(db::list_books(&state.db.lock().unwrap()).unwrap().len(), 1);
    assert_eq!(fs::read_dir(&books).unwrap().count(), 1);
    assert!(source.exists());
}
