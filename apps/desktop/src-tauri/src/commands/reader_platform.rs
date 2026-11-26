#[cfg(desktop)]
use super::desktop_speech::{open_voice_settings, DesktopSpeech};
#[cfg(any(target_os = "macos", target_os = "linux"))]
use std::process::Command;
#[cfg(any(desktop, target_os = "android"))]
use tauri::Manager;
#[cfg(target_os = "android")]
use tauri::Wry;
#[cfg(target_os = "android")]
use tauri_plugin_reader_platform::ReaderPlatform;
use url::Url;

#[cfg(desktop)]
#[derive(Default)]
pub(crate) struct DesktopReadingWindow(std::sync::Mutex<Option<bool>>);

#[cfg(target_os = "android")]
pub(crate) fn clean_android_book_staging(app: &tauri::AppHandle) {
    if let Ok(cache) = app.path().app_cache_dir() {
        let _ = std::fs::remove_dir_all(cache.join("reader-import-staging"));
    }
}

pub(crate) async fn invoke_android_reader(
    window: tauri::Window,
    command: &str,
    args: serde_json::Value,
) -> Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("unavailable".into());
    }
    #[cfg(target_os = "android")]
    return window
        .state::<ReaderPlatform<Wry>>()
        .0
        .run_mobile_plugin_async(command, args)
        .await
        .map_err(|_| "reader_platform_failed".into());
    #[cfg(not(target_os = "android"))]
    {
        let _ = (command, args);
        Err("unavailable".into())
    }
}

#[tauri::command]
pub(crate) async fn pick_reader_books(
    window: tauri::Window,
    downloads: bool,
) -> Result<serde_json::Value, String> {
    invoke_android_reader(
        window,
        "pickBooks",
        serde_json::json!({ "downloads": downloads }),
    )
    .await
}

#[tauri::command]
pub(crate) async fn list_reader_folders(
    window: tauri::Window,
) -> Result<serde_json::Value, String> {
    invoke_android_reader(window, "listFolders", serde_json::json!({})).await
}

#[tauri::command]
pub(crate) async fn refresh_reader_folders(
    window: tauri::Window,
) -> Result<serde_json::Value, String> {
    invoke_android_reader(window, "refreshFolders", serde_json::json!({})).await
}

#[tauri::command]
pub(crate) async fn pick_reader_folder(
    window: tauri::Window,
    source_id: Option<String>,
) -> Result<serde_json::Value, String> {
    invoke_android_reader(
        window,
        "pickFolder",
        serde_json::json!({ "sourceId": source_id }),
    )
    .await
}

#[tauri::command]
pub(crate) async fn forget_reader_folder(
    window: tauri::Window,
    source_id: String,
) -> Result<(), String> {
    invoke_android_reader(
        window,
        "forgetFolder",
        serde_json::json!({ "sourceId": source_id }),
    )
    .await
    .map(|_| ())
}

#[tauri::command]
pub(crate) async fn cancel_reader_scan(
    window: tauri::Window,
    source_id: String,
) -> Result<(), String> {
    invoke_android_reader(
        window,
        "cancelScan",
        serde_json::json!({ "sourceId": source_id }),
    )
    .await
    .map(|_| ())
}

#[tauri::command]
pub(crate) async fn scan_reader_folder(
    window: tauri::Window,
    source_id: String,
    offset: u32,
    include_txt: bool,
    excluded: Vec<String>,
    changes_only: Option<bool>,
) -> Result<serde_json::Value, String> {
    if offset > 25_000
        || excluded.len() > 80
        || excluded.iter().any(|entry| {
            entry.is_empty()
                || entry.len() > 1_024
                || entry
                    .split('/')
                    .any(|segment| segment.is_empty() || segment == "." || segment == "..")
                || entry.chars().any(char::is_control)
        })
    {
        return Err("invalid_scan_options".into());
    }
    invoke_android_reader(
        window,
        "scanFolder",
        serde_json::json!({
            "sourceId": source_id, "offset": offset, "includeTxt": include_txt, "excluded": excluded,
            "changesOnly": changes_only.unwrap_or(false),
        }),
    ).await
}

#[tauri::command]
pub(crate) async fn stage_reader_books(
    window: tauri::Window,
    batch_id: String,
) -> Result<serde_json::Value, String> {
    invoke_android_reader(
        window,
        "stageBooks",
        serde_json::json!({ "batchId": batch_id }),
    )
    .await
}

#[tauri::command]
pub(crate) async fn release_reader_books(
    window: tauri::Window,
    batch_id: String,
    completed_paths: Option<Vec<String>>,
) -> Result<(), String> {
    let completed_paths = completed_paths.unwrap_or_default();
    if completed_paths.len() > 100 || completed_paths.iter().any(|path| path.len() > 8192) {
        return Err("invalid_batch".into());
    }
    invoke_android_reader(
        window,
        "releaseBooks",
        serde_json::json!({ "batchId": batch_id, "completedPaths": completed_paths }),
    )
    .await
    .map(|_| ())
}

#[tauri::command]
pub(crate) async fn apply_reading_window(
    window: tauri::Window,
    immersive: bool,
    brightness: Option<f64>,
) -> Result<(), String> {
    if brightness.is_some_and(|value| !(0.05..=1.0).contains(&value)) {
        return Err("invalid_brightness".into());
    }
    #[cfg(desktop)]
    {
        if window.label() != "main" {
            return Err("unavailable".into());
        }
        let state = window.state::<DesktopReadingWindow>();
        let mut previous = state.0.lock().map_err(|_| "reader_window_failed")?;
        if immersive || previous.is_some() {
            let current = window.is_fullscreen().map_err(|_| "reader_window_failed")?;
            let next = if immersive {
                true
            } else {
                previous.unwrap_or(current)
            };
            if current != next {
                window
                    .set_fullscreen(next)
                    .map_err(|_| "reader_window_failed")?;
            }
            *previous = if immersive {
                Some(previous.unwrap_or(current))
            } else {
                None
            };
        }
        return Ok(());
    }
    #[cfg(not(desktop))]
    invoke_android_reader(
        window,
        "applyReadingWindow",
        serde_json::json!({ "immersive": immersive, "brightness": brightness }),
    )
    .await
    .map(|_| ())
}

#[tauri::command]
pub(crate) async fn list_reader_voices(window: tauri::Window) -> Result<serde_json::Value, String> {
    #[cfg(desktop)]
    {
        if window.label() != "main" {
            return Err("unavailable".into());
        }
        return tauri::async_runtime::spawn_blocking(move || {
            window.state::<DesktopSpeech>().list()
        })
        .await
        .map_err(|_| "reader_platform_failed".into());
    }
    #[cfg(not(desktop))]
    invoke_android_reader(window, "readerVoices", serde_json::json!({})).await
}

fn valid_speech_session(session: &str) -> bool {
    !session.is_empty()
        && session.len() <= 64
        && session
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

#[tauri::command]
pub(crate) async fn speak_reader_text(
    window: tauri::Window,
    session: String,
    text: String,
    language: Option<String>,
    voice: Option<String>,
    rate: f64,
) -> Result<serde_json::Value, String> {
    if !valid_speech_session(&session)
        || text.trim().is_empty()
        || text.encode_utf16().count() > 2000
        || !(0.5..=2.0).contains(&rate)
        || voice
            .as_ref()
            .is_some_and(|id| id.is_empty() || id.len() > 256)
        || language.as_ref().is_some_and(|tag| {
            tag.is_empty()
                || tag.len() > 64
                || !tag
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
    {
        return Err("invalid_speech_input".into());
    }
    #[cfg(desktop)]
    {
        if window.label() != "main" {
            return Err("unavailable".into());
        }
        return tauri::async_runtime::spawn_blocking(move || {
            window.state::<DesktopSpeech>().speak(
                &session,
                &text,
                language.as_deref(),
                voice.as_deref(),
                rate,
            )
        })
        .await
        .map_err(|_| "reader_platform_failed".into());
    }
    #[cfg(not(desktop))]
    invoke_android_reader(
        window,
        "speakReaderText",
        serde_json::json!({
            "session": session, "text": text, "language": language, "voice": voice, "rate": rate
        }),
    )
    .await
}

#[tauri::command]
pub(crate) async fn stop_reader_speech(
    window: tauri::Window,
    session: String,
) -> Result<(), String> {
    if !valid_speech_session(&session) {
        return Err("invalid_speech_session".into());
    }
    #[cfg(desktop)]
    {
        if window.label() != "main" {
            return Err("unavailable".into());
        }
        return tauri::async_runtime::spawn_blocking(move || {
            window.state::<DesktopSpeech>().stop(&session)
        })
        .await
        .map_err(|_| "reader_platform_failed".into());
    }
    #[cfg(not(desktop))]
    invoke_android_reader(
        window,
        "stopReaderSpeech",
        serde_json::json!({ "session": session }),
    )
    .await
    .map(|_| ())
}

#[tauri::command]
pub(crate) async fn install_reader_voice(window: tauri::Window) -> Result<(), String> {
    #[cfg(desktop)]
    {
        if window.label() != "main" {
            return Err("unavailable".into());
        }
        return open_voice_settings();
    }
    #[cfg(not(desktop))]
    invoke_android_reader(window, "installReaderVoice", serde_json::json!({}))
        .await
        .map(|_| ())
}

#[tauri::command]
pub(crate) async fn lookup_reader_text(
    window: tauri::Window,
    text: String,
    title: String,
) -> Result<(), String> {
    if window.label() != "main" || text.trim().is_empty() || text.len() > 128 * 1024 {
        return Err("invalid_text".into());
    }
    #[cfg(target_os = "macos")]
    {
        let _ = title;
        if matches!(text.trim(), "." | "..") {
            return Err("invalid_text".into());
        }
        let mut url = Url::parse("dict:///").map_err(|_| "invalid_text")?;
        url.path_segments_mut()
            .map_err(|_| "invalid_text")?
            .pop_if_empty()
            .push(text.trim());
        return open_macos_app(&["com.apple.Dictionary"], Some(url.as_str().to_owned())).await;
    }
    #[cfg(not(target_os = "macos"))]
    invoke_android_reader(
        window,
        "lookupText",
        serde_json::json!({ "text": text, "title": title }),
    )
    .await
    .map(|_| ())
}

#[tauri::command]
pub(crate) async fn open_reader_chatgpt_app(window: tauri::Window) -> Result<(), String> {
    if window.label() != "main" {
        return Err("unavailable".into());
    }
    #[cfg(target_os = "macos")]
    return open_macos_app(&["com.openai.codex", "com.openai.chat"], None).await;
    #[cfg(not(target_os = "macos"))]
    Err("unavailable".into())
}

#[cfg(target_os = "macos")]
async fn open_macos_app(bundle_ids: &'static [&str], url: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        for bundle_id in bundle_ids {
            let mut command = Command::new("/usr/bin/open");
            command.args(["-b", bundle_id]);
            if let Some(url) = url.as_deref() {
                command.arg(url);
            }
            if command.output().is_ok_and(|output| output.status.success()) {
                return Ok(());
            }
        }
        Err("app_unavailable".into())
    })
    .await
    .map_err(|_| "launch_failed")?
}

#[tauri::command]
pub(crate) async fn open_reader_search(window: tauri::Window, url: String) -> Result<(), String> {
    if window.label() != "main" {
        return Err("unavailable".into());
    }
    let url = Url::parse(&url).map_err(|_| "invalid_url")?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("invalid_url".into());
    }

    #[cfg(target_os = "android")]
    return window
        .state::<ReaderPlatform<Wry>>()
        .0
        .run_mobile_plugin_async("openWeb", serde_json::json!({ "url": url.as_str() }))
        .await
        .map_err(|_| "launch_failed".into());

    #[cfg(not(target_os = "android"))]
    open_desktop_url(url.as_str())
}

#[tauri::command]
pub(crate) async fn share_reader_question(
    window: tauri::Window,
    text: String,
    title: String,
) -> Result<(), String> {
    if window.label() != "main" || text.trim().is_empty() || text.len() > 128 * 1024 {
        return Err("invalid_text".into());
    }

    #[cfg(target_os = "android")]
    return window
        .state::<ReaderPlatform<Wry>>()
        .0
        .run_mobile_plugin_async(
            "shareText",
            serde_json::json!({ "text": text, "title": title }),
        )
        .await
        .map_err(|_| "launch_failed".into());

    #[cfg(not(target_os = "android"))]
    {
        let _ = title;
        Err("unavailable".into())
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn open_desktop_url(url: &str) -> Result<(), String> {
    let program = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    Command::new(program)
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|_| "launch_failed".into())
}

#[cfg(target_os = "windows")]
fn open_desktop_url(url: &str) -> Result<(), String> {
    use std::ptr::null;
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

    let url: Vec<u16> = url.encode_utf16().chain([0]).collect();
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            null(),
            url.as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        )
    };
    if result as isize > 32 {
        Ok(())
    } else {
        Err("launch_failed".into())
    }
}

#[cfg(not(any(
    target_os = "android",
    target_os = "macos",
    target_os = "linux",
    target_os = "windows"
)))]
fn open_desktop_url(_: &str) -> Result<(), String> {
    Err("unavailable".into())
}
