use std::fs::File;
use std::io;
use tauri::AppHandle;
use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};
use url::Url;

pub(super) fn content_uri(value: &str) -> Option<Url> {
    Url::parse(value)
        .ok()
        .filter(|uri| uri.scheme() == "content")
}

pub(super) fn open_for_read(app: &AppHandle, uri: Url) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    app.fs().open(FilePath::Url(uri), options)
}

pub(super) fn open_for_write(app: &AppHandle, uri: Url) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).truncate(true);
    app.fs().open(FilePath::Url(uri), options)
}
