//! 网盘/直链下载：边下边算 SHA-256，支持 Range 续传、进度回调与取消。
//!
//! 重定向只跟随白名单里的主机：网盘的 dlink 会 302 到自家 CDN，
//! 但请求可能带 access_token，跟随到任意站点等于把令牌交给对方。

use sha2::{Digest, Sha256};
use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use url::Url;

const CHUNK: usize = 64 * 1024;
const PROGRESS_EVERY: Duration = Duration::from_millis(250);

#[derive(Clone)]
pub struct Allowlist {
    any: bool,
    hosts: Vec<String>,
    /// 直链来自任意粘贴文本，拒绝本机/内网地址，避免被当成访问内网的跳板。
    block_private: bool,
}

impl Allowlist {
    #[cfg(test)]
    pub fn any() -> Self {
        Self {
            any: true,
            hosts: Vec::new(),
            block_private: false,
        }
    }

    pub fn public() -> Self {
        Self {
            any: true,
            hosts: Vec::new(),
            block_private: true,
        }
    }

    pub fn hosts(list: &[&str]) -> Self {
        Self {
            any: false,
            hosts: list.iter().map(|item| item.to_ascii_lowercase()).collect(),
            block_private: false,
        }
    }

    pub fn allows(&self, url: &Url) -> bool {
        if !matches!(url.scheme(), "http" | "https") {
            return false;
        }
        if self.block_private && is_private_host(url) {
            return false;
        }
        if self.any {
            return true;
        }
        let host = url
            .host_str()
            .unwrap_or_default()
            .trim_end_matches('.')
            .to_ascii_lowercase();
        self.hosts
            .iter()
            .any(|suffix| host == *suffix || host.ends_with(&format!(".{suffix}")))
    }
}

fn is_private_host(url: &Url) -> bool {
    let Some(host) = url.host_str() else {
        return true;
    };
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    // 解析结果里 IPv6 带方括号（"[::1]"），剥掉才能当成地址判断。
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    if bare == "localhost" || bare.ends_with(".local") {
        return true;
    }
    let Ok(ip) = bare.parse::<std::net::IpAddr>() else {
        return false;
    };
    match ip {
        std::net::IpAddr::V4(ip) => {
            ip.is_private()
                || ip.is_loopback()
                || ip.is_link_local()
                || ip.is_broadcast()
                || ip.is_unspecified()
                || ip.is_multicast()
        }
        std::net::IpAddr::V6(ip) => {
            ip.is_loopback()
                || ip.is_unspecified()
                || ip.is_multicast()
                || (ip.segments()[0] & 0xfe00) == 0xfc00
        }
    }
}

#[derive(Debug)]
pub enum DownloadError {
    Cancelled,
    TooLarge(u64),
    Http(u16),
    BlockedHost(String),
    Network(String),
    Io(String),
}

impl fmt::Display for DownloadError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            DownloadError::Cancelled => write!(f, "已取消"),
            DownloadError::TooLarge(bytes) => {
                write!(f, "文件超过大小上限（{} MB）", bytes / (1024 * 1024))
            }
            DownloadError::Http(status) => match status {
                401 | 403 => write!(f, "网盘拒绝了访问（{status}），授权可能已过期"),
                404 => write!(f, "文件不存在或无权访问（404）"),
                _ => write!(f, "下载失败（HTTP {status}）"),
            },
            DownloadError::BlockedHost(host) => write!(f, "下载地址不被允许：{host}"),
            DownloadError::Network(message) => write!(f, "网络错误：{message}"),
            DownloadError::Io(message) => write!(f, "写入文件失败：{message}"),
        }
    }
}

pub struct DownloadRequest {
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub allow: Allowlist,
    pub dest: PathBuf,
    pub max_bytes: u64,
    pub cancel: Arc<AtomicBool>,
}

pub struct Progress {
    pub downloaded: u64,
    pub total: Option<u64>,
}

#[derive(Debug)]
pub struct Downloaded {
    pub bytes: u64,
    pub sha256: String,
    pub file_name: Option<String>,
    pub content_type: Option<String>,
}

pub fn download<F>(request: &DownloadRequest, progress: &mut F) -> Result<Downloaded, DownloadError>
where
    F: FnMut(Progress),
{
    let start = Url::parse(&request.url)
        .map_err(|_| DownloadError::Network("链接格式不正确".to_string()))?;
    if !request.allow.allows(&start) {
        return Err(DownloadError::BlockedHost(
            start.host_str().unwrap_or_default().to_string(),
        ));
    }
    let allow = request.allow.clone();
    let client = reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(30))
        // 书籍可能有几百 MB，不能沿用默认的整体超时。
        .timeout(None::<Duration>)
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            if attempt.previous().len() >= 6 {
                return attempt.error("重定向次数过多");
            }
            if allow.allows(attempt.url()) {
                attempt.follow()
            } else {
                attempt.error("重定向到未授权站点")
            }
        }))
        .build()
        .map_err(|error| DownloadError::Network(error.without_url().to_string()))?;

    let mut offset = fs::metadata(&request.dest)
        .map(|meta| meta.len())
        .unwrap_or(0);
    if offset > request.max_bytes {
        return Err(DownloadError::TooLarge(offset));
    }

    let mut response = send(&client, request, offset)?;
    let status = response.status();

    if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE && offset > 0 {
        // 本地残留比远端文件还长：丢掉重下。
        let _ = fs::remove_file(&request.dest);
        offset = 0;
        response = send(&client, request, 0)?;
    } else if status == reqwest::StatusCode::OK && offset > 0 {
        // 服务端忽略了 Range，只能从头写。
        offset = 0;
    } else if !status.is_success() {
        return Err(DownloadError::Http(status.as_u16()));
    }

    let content_type = header(&response, "content-type");
    let file_name = header(&response, "content-disposition")
        .and_then(|value| file_name_from_disposition(&value));
    let total = response
        .content_length()
        .map(|length| length.saturating_add(offset))
        .filter(|value| *value > 0);
    if let Some(total) = total {
        if total > request.max_bytes {
            return Err(DownloadError::TooLarge(total));
        }
    }

    let mut hasher = Sha256::new();
    if offset > 0 {
        hash_prefix(&request.dest, &mut hasher)?;
    }
    let mut file = if offset > 0 {
        OpenOptions::new()
            .append(true)
            .open(&request.dest)
            .map_err(io_error)?
    } else {
        File::create(&request.dest).map_err(io_error)?
    };

    let mut buffer = vec![0u8; CHUNK];
    let mut done = offset;
    let mut last_report = Instant::now();
    loop {
        if request.cancel.load(Ordering::Relaxed) {
            return Err(DownloadError::Cancelled);
        }
        let read = response
            .read(&mut buffer)
            .map_err(|error| DownloadError::Network(error.to_string()))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        file.write_all(&buffer[..read]).map_err(io_error)?;
        done += read as u64;
        if done > request.max_bytes {
            return Err(DownloadError::TooLarge(done));
        }
        if last_report.elapsed() >= PROGRESS_EVERY {
            progress(Progress {
                downloaded: done,
                total,
            });
            last_report = Instant::now();
        }
    }
    if request.cancel.load(Ordering::Relaxed) {
        return Err(DownloadError::Cancelled);
    }
    file.flush().map_err(io_error)?;
    file.sync_all().map_err(io_error)?;
    progress(Progress {
        downloaded: done,
        total: Some(total.unwrap_or(done)),
    });

    Ok(Downloaded {
        bytes: done,
        sha256: hex::encode(hasher.finalize()),
        file_name,
        content_type,
    })
}

fn send(
    client: &reqwest::blocking::Client,
    request: &DownloadRequest,
    offset: u64,
) -> Result<reqwest::blocking::Response, DownloadError> {
    let mut builder = client
        .get(&request.url)
        .header(reqwest::header::USER_AGENT, "Glossa/0.1");
    for (name, value) in &request.headers {
        builder = builder.header(name.as_str(), value.as_str());
    }
    if offset > 0 {
        builder = builder.header(reqwest::header::RANGE, format!("bytes={offset}-"));
    }
    builder
        .send()
        .map_err(|error| DownloadError::Network(error.without_url().to_string()))
}

fn hash_prefix(path: &Path, hasher: &mut Sha256) -> Result<(), DownloadError> {
    let mut file = File::open(path).map_err(io_error)?;
    let mut buffer = vec![0u8; CHUNK];
    loop {
        match file.read(&mut buffer) {
            Ok(0) => return Ok(()),
            Ok(read) => hasher.update(&buffer[..read]),
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(error) => return Err(io_error(error)),
        }
    }
}

fn header(response: &reqwest::blocking::Response, name: &str) -> Option<String> {
    response
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

fn file_name_from_disposition(value: &str) -> Option<String> {
    let lower = value.to_ascii_lowercase();
    if let Some(index) = lower.find("filename*=") {
        let rest = &value[index + "filename*=".len()..];
        let rest = rest.split(';').next().unwrap_or(rest).trim();
        // RFC 5987: charset'lang'percent-encoded
        let encoded = rest.rsplit('\'').next().unwrap_or(rest);
        return Some(super::percent_decode(encoded));
    }
    if let Some(index) = lower.find("filename=") {
        let rest = &value[index + "filename=".len()..];
        let rest = rest.split(';').next().unwrap_or(rest).trim();
        let name = rest.trim_matches('"').trim();
        if !name.is_empty() {
            return Some(super::percent_decode(name));
        }
    }
    None
}

fn io_error(error: std::io::Error) -> DownloadError {
    DownloadError::Io(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{TcpListener, TcpStream};
    use std::thread;

    type Handler =
        dyn Fn(&str, &[(String, String)]) -> (u16, Vec<(String, String)>, Vec<u8>) + Send + Sync;

    struct Server {
        base: String,
        stop: Arc<AtomicBool>,
        join: Option<thread::JoinHandle<()>>,
    }

    impl Server {
        fn url(&self, path: &str) -> String {
            format!("{}{path}", self.base)
        }
    }

    impl Drop for Server {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            if let Some(join) = self.join.take() {
                let _ = join.join();
            }
        }
    }

    fn serve(
        handler: impl Fn(&str, &[(String, String)]) -> (u16, Vec<(String, String)>, Vec<u8>)
            + Send
            + Sync
            + 'static,
    ) -> Server {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let stop = Arc::new(AtomicBool::new(false));
        let worker_stop = stop.clone();
        let handler: Arc<Handler> = Arc::new(handler);
        let join = thread::spawn(move || {
            while !worker_stop.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((stream, _)) => handle_connection(stream, handler.as_ref()),
                    Err(ref error) if error.kind() == ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(5))
                    }
                    Err(_) => break,
                }
            }
        });
        Server {
            base: format!("http://127.0.0.1:{port}"),
            stop,
            join: Some(join),
        }
    }

    fn handle_connection(mut stream: TcpStream, handler: &Handler) {
        use std::io::{BufRead, BufReader};
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let reader_stream = match stream.try_clone() {
            Ok(value) => value,
            Err(_) => return,
        };
        let mut reader = BufReader::new(reader_stream);
        let mut request_line = String::new();
        if reader.read_line(&mut request_line).unwrap_or(0) == 0 {
            return;
        }
        let mut headers = Vec::new();
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).unwrap_or(0) == 0 {
                break;
            }
            let line = line.trim_end();
            if line.is_empty() {
                break;
            }
            if let Some((name, value)) = line.split_once(':') {
                headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
            }
        }
        let path = request_line
            .split_whitespace()
            .nth(1)
            .unwrap_or("/")
            .to_string();
        let (status, extra, body) = handler(&path, &headers);
        let mut head = format!(
            "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n",
            body.len()
        );
        for (name, value) in extra {
            head.push_str(&format!("{name}: {value}\r\n"));
        }
        head.push_str("\r\n");
        let _ = stream.write_all(head.as_bytes());
        let _ = stream.write_all(&body);
        let _ = stream.flush();
    }

    fn temp_file(name: &str) -> PathBuf {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "glossa-cloud-dl-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir.join(name)
    }

    fn request(url: String, dest: &Path) -> DownloadRequest {
        DownloadRequest {
            url,
            headers: Vec::new(),
            allow: Allowlist::any(),
            dest: dest.to_path_buf(),
            max_bytes: 16 * 1024 * 1024,
            cancel: Arc::new(AtomicBool::new(false)),
        }
    }

    fn body(len: usize) -> Vec<u8> {
        (0..len).map(|index| (index % 251) as u8).collect()
    }

    #[test]
    fn downloads_streams_and_hashes() {
        let payload = body(120_000);
        let served = payload.clone();
        let server = serve(move |_path, _headers| {
            (
                200,
                vec![(
                    "Content-Type".to_string(),
                    "application/epub+zip".to_string(),
                )],
                served.clone(),
            )
        });
        let dest = temp_file("book.epub.part");
        let mut reports = Vec::new();
        let outcome = download(&request(server.url("/book.epub"), &dest), &mut |p| {
            reports.push((p.downloaded, p.total))
        })
        .unwrap();

        assert_eq!(outcome.bytes, payload.len() as u64);
        assert_eq!(outcome.sha256, hex::encode(Sha256::digest(&payload)));
        assert_eq!(
            outcome.content_type.as_deref(),
            Some("application/epub+zip")
        );
        assert_eq!(fs::read(&dest).unwrap(), payload);
        assert_eq!(
            reports.last().copied(),
            Some((payload.len() as u64, Some(payload.len() as u64)))
        );
        let _ = fs::remove_file(&dest);
    }

    #[test]
    fn resumes_partial_download_with_range() {
        let payload = body(40_000);
        let served = payload.clone();
        let seen_ranges = Arc::new(std::sync::Mutex::new(Vec::new()));
        let record = Arc::clone(&seen_ranges);
        let server = serve(move |_path, headers| {
            let range = headers
                .iter()
                .find(|(name, _)| name == "range")
                .map(|(_, value)| value.clone())
                .unwrap_or_default();
            record.lock().unwrap().push(range.clone());
            let offset: usize = range
                .trim_start_matches("bytes=")
                .trim_end_matches('-')
                .parse()
                .unwrap_or(0);
            (
                206,
                vec![(
                    "Content-Range".to_string(),
                    format!("bytes {offset}-{}/{}", served.len() - 1, served.len()),
                )],
                served[offset..].to_vec(),
            )
        });
        let dest = temp_file("book.epub.part");
        fs::write(&dest, &payload[..15_000]).unwrap();

        let outcome = download(&request(server.url("/book.epub"), &dest), &mut |_| {}).unwrap();
        assert_eq!(seen_ranges.lock().unwrap().as_slice(), ["bytes=15000-"]);
        assert_eq!(outcome.bytes, payload.len() as u64);
        assert_eq!(outcome.sha256, hex::encode(Sha256::digest(&payload)));
        assert_eq!(fs::read(&dest).unwrap(), payload);
        let _ = fs::remove_file(&dest);
    }

    #[test]
    fn restarts_when_server_ignores_range() {
        let payload = body(9_000);
        let served = payload.clone();
        let server = serve(move |_path, _headers| (200, Vec::new(), served.clone()));
        let dest = temp_file("book.epub.part");
        fs::write(&dest, vec![9u8; 3_000]).unwrap();

        let outcome = download(&request(server.url("/book.epub"), &dest), &mut |_| {}).unwrap();
        assert_eq!(outcome.bytes, payload.len() as u64);
        assert_eq!(fs::read(&dest).unwrap(), payload);
        let _ = fs::remove_file(&dest);
    }

    #[test]
    fn follows_redirect_inside_allowlist_only() {
        let payload = b"epub-data".to_vec();
        let served = payload.clone();
        let server = serve(move |path, _headers| match path {
            "/start" => (
                302,
                vec![("Location".to_string(), "/real.epub".to_string())],
                Vec::new(),
            ),
            _ => (200, Vec::new(), served.clone()),
        });
        let dest = temp_file("book.epub.part");
        let _outcome = download(&request(server.url("/start"), &dest), &mut |_| {}).unwrap();
        assert_eq!(fs::read(&dest).unwrap(), payload);

        let server2 = serve(|_path, _headers| {
            (
                302,
                vec![("Location".to_string(), "http://evil.invalid/x".to_string())],
                Vec::new(),
            )
        });
        let dest2 = temp_file("book2.epub.part");
        let mut blocked = DownloadRequest {
            url: server2.url("/start"),
            headers: Vec::new(),
            allow: Allowlist::hosts(&["127.0.0.1"]),
            dest: dest2.clone(),
            max_bytes: 1024,
            cancel: Arc::new(AtomicBool::new(false)),
        };
        let error = download(&mut blocked, &mut |_| {}).unwrap_err();
        assert!(matches!(error, DownloadError::Network(_)), "{error}");
        assert!(!dest2.exists());
        let _ = fs::remove_file(&dest);
    }

    #[test]
    fn stops_when_cancelled_or_too_large() {
        let server = serve(|_path, _headers| (200, Vec::new(), body(5_000)));
        let dest = temp_file("book.epub.part");
        let mut cancelled = request(server.url("/book.epub"), &dest);
        cancelled.cancel = Arc::new(AtomicBool::new(true));
        assert!(matches!(
            download(&mut cancelled, &mut |_| {}).unwrap_err(),
            DownloadError::Cancelled
        ));

        let mut limited = request(server.url("/book.epub"), &dest);
        limited.max_bytes = 1_000;
        let error = download(&mut limited, &mut |_| {}).unwrap_err();
        assert!(matches!(error, DownloadError::TooLarge(_)), "{error}");
        let _ = fs::remove_file(&dest);
    }

    #[test]
    fn maps_http_failures_to_readable_errors() {
        let server = serve(|_path, _headers| (403, Vec::new(), Vec::new()));
        let dest = temp_file("book.epub.part");
        let error = download(&request(server.url("/book.epub"), &dest), &mut |_| {}).unwrap_err();
        assert_eq!(error.to_string(), "网盘拒绝了访问（403），授权可能已过期");
    }

    #[test]
    fn public_allowlist_rejects_local_and_private_hosts() {
        let allow = Allowlist::public();
        for url in [
            "http://127.0.0.1/book.epub",
            "http://localhost:8080/book.epub",
            "http://192.168.0.10/book.epub",
            "http://10.0.0.2/book.epub",
            "http://169.254.1.1/book.epub",
            "http://[::1]/book.epub",
            "http://nas.local/book.epub",
        ] {
            assert!(
                !allow.allows(&Url::parse(url).unwrap()),
                "{url} should be blocked"
            );
        }
        assert!(allow.allows(&Url::parse("https://d.pcs.baidu.com/file.epub").unwrap()));
        assert!(allow.allows(&Url::parse("https://8.8.8.8/book.epub").unwrap()));
    }

    #[test]
    fn public_allowlist_blocks_before_any_request() {
        let dest = temp_file("book.epub.part");
        let mut guard = request("http://127.0.0.1/book.epub".to_string(), &dest);
        guard.allow = Allowlist::public();
        let error = download(&guard, &mut |_| {}).unwrap_err();
        assert!(matches!(error, DownloadError::BlockedHost(_)));
        assert_eq!(error.to_string(), "下载地址不被允许：127.0.0.1");
        assert!(!dest.exists());
    }

    #[test]
    fn reads_encoded_content_disposition() {
        assert_eq!(
            file_name_from_disposition("attachment; filename*=UTF-8''%E4%B9%A6.epub"),
            Some("书.epub".to_string())
        );
        assert_eq!(
            file_name_from_disposition("attachment; filename=\"a b.pdf\""),
            Some("a b.pdf".to_string())
        );
    }
}
