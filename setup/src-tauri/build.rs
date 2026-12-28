// Puts the app installer (payload) inside this setup program.
// Linux: payload/app.deb   Windows: payload/app-setup.exe
use std::path::Path;

fn main() {
    let os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let name = if os == "windows" { "app-setup.exe" } else { "app.deb" };
    let src = Path::new("payload").join(name);
    let out = Path::new(&std::env::var("OUT_DIR").unwrap()).join("payload.bin");
    if src.exists() {
        std::fs::copy(&src, &out).expect("copy payload");
    } else {
        println!("cargo:warning=No payload at {} - the setup will build, but cannot install anything.", src.display());
        std::fs::write(&out, b"").unwrap();
    }
    println!("cargo:rerun-if-changed=payload");
    // version of the app inside, from the app's own config
    let conf = std::fs::read_to_string("../../src-tauri/tauri.conf.json").unwrap_or_default();
    let v: serde_json::Value = serde_json::from_str(&conf).unwrap_or_default();
    println!("cargo:rustc-env=APP_VERSION={}", v["version"].as_str().unwrap_or("1.0.0"));
    println!("cargo:rerun-if-changed=../../src-tauri/tauri.conf.json");
    tauri_build::build()
}
