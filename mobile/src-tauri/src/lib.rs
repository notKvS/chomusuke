mod range;
mod selftest;
mod stream;

use tauri::Manager;
use tokio::sync::watch;

/// The test track's URL once the self-test has seeded and re-added it, or why it failed.
struct TestTrack(watch::Receiver<Option<Result<String, String>>>);

#[tauri::command]
async fn test_track(track: tauri::State<'_, TestTrack>) -> Result<String, String> {
    let mut ready = track.0.clone();
    let outcome = ready
        .wait_for(Option::is_some)
        .await
        .map_err(|e| e.to_string())?;
    outcome
        .clone()
        .unwrap_or_else(|| Err("the self-test never finished".into()))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let dir = app.path().app_cache_dir()?.join("selftest");
            let (done, ready) = watch::channel(None);
            app.manage(TestTrack(ready));
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                // A fresh start each launch, so the download really comes from the seeding session.
                let _ = std::fs::remove_dir_all(&dir);
                let outcome = async {
                    let test = selftest::start(&dir).await?;
                    let base = stream::start(test.torrent.clone()).await?;
                    handle.manage(test);
                    anyhow::Ok(format!("{base}/0"))
                }
                .await
                .map_err(|e| format!("{e:#}"));
                let _ = done.send(Some(outcome));
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![test_track])
        .run(tauri::generate_context!())
        .expect("error while running Chomusuke");
}
