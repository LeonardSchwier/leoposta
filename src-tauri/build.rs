fn main() {
    // `window_action` is the only app command; the page reaches it through the
    // runtime capability in lib.rs (`allow-window-action`, main window, exact origin).
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["window_action"])),
    )
    .expect("failed to run tauri-build");
}
