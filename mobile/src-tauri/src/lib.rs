mod engine;
#[cfg(feature = "fixture")]
mod fixture;
mod hls;
mod http_source;
mod range;
mod stream;

use engine::{AddError, AddSource, Engine, TorrentMeta, TorrentStats};
use http_source::HttpFile;
use tauri::{Manager, State};

#[tauri::command]
async fn torrent_add(
    source: AddSource,
    engine: State<'_, Engine>,
) -> Result<TorrentMeta, AddError> {
    engine.add(source).await
}

#[tauri::command]
async fn torrent_remove(info_hash: String, engine: State<'_, Engine>) -> Result<(), String> {
    engine.remove(&info_hash).await
}

#[tauri::command]
fn torrent_stats(engine: State<'_, Engine>) -> Vec<TorrentStats> {
    engine.stats()
}

#[tauri::command]
fn media_base(engine: State<'_, Engine>) -> String {
    engine.media_base().to_owned()
}

#[tauri::command]
fn http_album(id: String, files: Vec<HttpFile>, engine: State<'_, Engine>) -> Result<(), String> {
    engine.http_album(id, files)
}

#[tauri::command]
fn http_base(engine: State<'_, Engine>) -> String {
    engine.http_base().to_owned()
}

#[cfg(feature = "fixture")]
#[tauri::command]
fn fixture_magnet(engine: State<'_, Engine>) -> String {
    engine.fixture_magnet().to_owned()
}

/// Registers PlayerPlugin.kt. The page calls its commands directly; Tauri forwards them to Kotlin.
#[cfg(target_os = "android")]
fn native_player() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("player")
        .setup(|_, api| {
            api.register_android_plugin("com.chomusuke.app", "PlayerPlugin")?;
            Ok(())
        })
        .build()
}

/// Registers SecretsPlugin.kt, which hands the page its Keystore-wrapped data key.
#[cfg(target_os = "android")]
fn native_secrets() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("secrets")
        .setup(|_, api| {
            api.register_android_plugin("com.chomusuke.app", "SecretsPlugin")?;
            Ok(())
        })
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init());
    #[cfg(target_os = "android")]
    let builder = builder.plugin(native_player()).plugin(native_secrets());
    builder
        .setup(|app| {
            let dir = app.path().app_cache_dir()?.join("torrents");
            let engine = tauri::async_runtime::block_on(Engine::start(&dir))?;
            app.manage(engine);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            torrent_add,
            torrent_remove,
            torrent_stats,
            media_base,
            http_album,
            http_base,
            #[cfg(feature = "fixture")]
            fixture_magnet,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Chomusuke");
}
