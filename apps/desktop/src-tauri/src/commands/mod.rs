//! Tauri IPC adapters, grouped by domain. Business operations live in repositories and services.
#[cfg(target_os = "android")]
mod android_document;
pub(crate) mod annotations;
pub(crate) mod assistant;
pub(crate) mod backup;
pub(crate) mod checkpoints;
pub(crate) mod compile;
#[cfg(desktop)]
pub(crate) mod desktop_folders;
#[cfg(desktop)]
pub(crate) mod desktop_speech;
pub(crate) mod diagnostics;
pub(crate) mod dictionary;
pub(crate) mod domain;
pub(crate) mod exports;
pub(crate) mod knowledge;
pub(crate) mod knowledge_changes;
pub(crate) mod knowledge_pack;
pub(crate) mod learning;
pub(crate) mod library;
pub(crate) mod plugins;
pub(crate) mod reader_platform;
pub(crate) mod reading;
pub(crate) mod search;
pub(crate) mod settings;
pub(crate) mod translation;
pub(crate) mod wiki;
