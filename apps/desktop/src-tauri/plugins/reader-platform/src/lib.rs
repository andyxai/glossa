use tauri::{plugin::TauriPlugin, Runtime};

#[cfg(target_os = "android")]
pub struct ReaderPlatform<R: Runtime>(pub tauri::plugin::PluginHandle<R>);

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("reader-platform")
        .setup(|app, api| {
            #[cfg(target_os = "android")]
            {
                use tauri::Manager;
                let handle = api.register_android_plugin("com.glossa.platform", "ReaderPlatform")?;
                app.manage(ReaderPlatform(handle));
            }
            #[cfg(not(target_os = "android"))]
            let _ = (app, api);
            Ok(())
        })
        .build()
}
