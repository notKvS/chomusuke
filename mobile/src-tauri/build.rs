fn main() {
    // The native player (PlayerPlugin.kt) has no crate of its own, so its command permissions are declared here.
    // Snake case: Tauri maps `plugin:player|set_queue` to the Kotlin method `setQueue`.
    let player = tauri_build::InlinedPlugin::new()
        .commands(&[
            "set_queue",
            "play",
            "pause",
            "seek",
            "register_listener",
            "remove_listener",
        ])
        .default_permission(tauri_build::DefaultPermissionRule::AllowAllCommands);
    let secrets = tauri_build::InlinedPlugin::new()
        .commands(&["data_key"])
        .default_permission(tauri_build::DefaultPermissionRule::AllowAllCommands);
    // Declaring a plugin makes Tauri check app commands against the ACL too, so they need permissions as well.
    let app = tauri_build::AppManifest::new().commands(&[
        "torrent_add",
        "torrent_remove",
        "torrent_stats",
        "media_base",
        "http_album",
        "http_track",
        "http_base",
        // Only exists in `fixture` builds; a permission for a missing command is harmless.
        "fixture_magnet",
    ]);
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .plugin("player", player)
            .plugin("secrets", secrets)
            .app_manifest(app),
    )
    .expect("failed to run tauri-build");
}
