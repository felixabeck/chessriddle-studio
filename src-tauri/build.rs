use std::{env, path::Path};

fn main() {
    let mut attributes = tauri_build::Attributes::new();
    let targets_msvc = env::var("CARGO_CFG_TARGET_ENV").is_ok_and(|target| target == "msvc");
    if targets_msvc {
        link_manifest_into_every_program();
        attributes = attributes
            .windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest());
    }
    tauri_build::try_build(attributes).expect("the Tauri build step failed");
}

/// Tauri needs version 6 of the Common Controls, which Windows loads only for a program whose
/// manifest asks for it. `tauri_build` puts its manifest into the application alone, so the
/// library's test program stopped at load with `0xc0000139` before its first test. The linker
/// embeds the same manifest into every program instead; `/MANIFESTUAC:NO` keeps it unchanged.
fn link_manifest_into_every_program() {
    let manifest = Path::new(&env::var("CARGO_MANIFEST_DIR").expect("cargo sets the package root"))
        .join("windows")
        .join("app-manifest.xml");
    println!("cargo:rerun-if-changed={}", manifest.display());
    println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
    println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
    println!("cargo:rustc-link-arg=/MANIFESTUAC:NO");
}
