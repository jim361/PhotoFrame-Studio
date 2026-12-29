fn main() {
    if std::env::var_os("CARGO_FEATURE_NATIVE_HARNESS").is_some()
        && std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
    {
        // Tauri embeds its manifest into application binaries, not Cargo examples.
        // MockRuntime still links Common Controls through Tauri's Windows crates.
        let manifest = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap())
            .join("examples/native_host_harness.manifest");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg-examples=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg-examples=/MANIFESTINPUT:{}", manifest.display());
    }
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "desktop_begin_save",
            "desktop_write_chunk",
            "desktop_commit_save",
            "desktop_abort_save",
            "desktop_begin_batch",
            "desktop_begin_batch_item",
            "desktop_batch_commit_save",
            "desktop_end_batch",
            "desktop_open_output_folder",
            "desktop_confirm_discard",
            "desktop_font_families",
            "desktop_read_logos",
            "desktop_open_logo_folder",
            "desktop_validate_cube",
            "desktop_native_info",
            "desktop_native_render",
            "desktop_native_read_reply",
            "desktop_native_cancel",
            "desktop_native_drain",
            "desktop_native_resume",
        ]),
    ))
    .expect("Tauri build configuration failed");
}
