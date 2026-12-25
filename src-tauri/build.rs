fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["window_action", "save_download", "open_download", "pick_folder", "relaunch", "set_spellcheck", "notify"])),
    )
    .expect("failed to run tauri-build");
}
