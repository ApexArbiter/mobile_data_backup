//! Setup for Android & iPhone Backup: a dark, animated installer.
//! It carries the app installer inside and runs it:
//!   Linux:   pkexec apt-get install ./app.deb   (asks for the password in a system window)
//!   Windows: the app's own setup, silently, just for this user (no admin needed)
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use tauri::{AppHandle, Emitter};

static PAYLOAD: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/payload.bin"));
const APP_VERSION: &str = env!("APP_VERSION");
#[cfg(target_os = "linux")]
const PKG: &str = "android-and-i-phone-backup";
/// The app's earlier name; the new package replaces it.
#[cfg(target_os = "linux")]
const OLD_PKG: &str = "i-phone-photo-backup";

#[derive(Serialize)]
struct Info {
    os: &'static str,
    version: &'static str,
    /// version already installed, if any ("" when installed but version unknown)
    installed: Option<String>,
    payload_ok: bool,
    size_mb: f64,
}

fn step(app: &AppHandle, pct: u32, text: &str) {
    let _ = app.emit("step", serde_json::json!({ "pct": pct, "text": text }));
}

#[cfg(target_os = "windows")]
fn win_dir() -> Option<PathBuf> {
    dirs::data_local_dir().map(|d| d.join("Android and iPhone Backup"))
}
/// Where the app was installed under its earlier name.
#[cfg(target_os = "windows")]
fn old_win_dir() -> Option<PathBuf> {
    dirs::data_local_dir().map(|d| d.join("iPhone Photo Backup")).filter(|d| d.join("uninstall.exe").exists())
}
#[cfg(target_os = "windows")]
fn win_exe() -> Option<PathBuf> {
    exe_in(win_dir()?)
}
#[cfg(target_os = "windows")]
fn exe_in(dir: PathBuf) -> Option<PathBuf> {
    std::fs::read_dir(&dir).ok()?.flatten().map(|e| e.path()).find(|p| {
        let n = p.file_name().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
        n.ends_with(".exe") && !n.starts_with("uninstall")
    })
}

fn installed() -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        for pkg in [PKG, OLD_PKG] {
            let Ok(out) = Command::new("dpkg-query").args(["-W", "-f=${Status} ${Version}", pkg]).output() else { continue };
            let s = String::from_utf8_lossy(&out.stdout).to_string();
            if out.status.success() && s.contains("install ok installed") {
                return Some(s.rsplit(' ').next().unwrap_or("").to_string());
            }
        }
        None
    }
    #[cfg(target_os = "windows")]
    {
        win_exe().or_else(|| old_win_dir().and_then(exe_in)).map(|_| String::new())
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    None
}

#[tauri::command]
fn info() -> Info {
    Info {
        os: if cfg!(windows) { "windows" } else if cfg!(target_os = "linux") { "linux" } else { "other" },
        version: APP_VERSION,
        installed: installed(),
        payload_ok: !PAYLOAD.is_empty(),
        size_mb: PAYLOAD.len() as f64 / 1_048_576.0,
    }
}

/// Write the payload to a fresh temp folder that only this user can change.
fn unpack(name: &str) -> Result<PathBuf, String> {
    if PAYLOAD.is_empty() {
        return Err("This setup file is empty: it was built without the app inside.".into());
    }
    let dir = std::env::temp_dir().join(format!("android-iphone-backup-setup-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let p = dir.join(name);
    std::fs::write(&p, PAYLOAD).map_err(|e| format!("Could not write the setup files: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755));
        let _ = std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o644));
    }
    Ok(p)
}

/// Run a command, turning known output lines into progress steps.
fn run_with_steps(app: &AppHandle, cmd: &mut Command, marks: &[(&str, u32, &str)]) -> Result<(), String> {
    let mut child = cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
    let stderr = child.stderr.take().unwrap();
    let err_thread = std::thread::spawn(move || {
        BufReader::new(stderr).lines().map_while(Result::ok).collect::<Vec<_>>().join("\n")
    });
    if let Some(out) = child.stdout.take() {
        for line in BufReader::new(out).lines().map_while(Result::ok) {
            if let Some((_, pct, text)) = marks.iter().find(|(k, _, _)| line.contains(k)) {
                step(app, *pct, text);
            }
        }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    let err = err_thread.join().unwrap_or_default();
    match status.code() {
        Some(0) => Ok(()),
        Some(126) | Some(127) if cfg!(unix) => Err("The password window was closed, so nothing was installed.".into()),
        _ => Err(err.lines().filter(|l| !l.trim().is_empty() && !l.starts_with("WARNING")).last().unwrap_or("Setup failed.").to_string()),
    }
}

#[tauri::command(async)]
fn install(app: AppHandle) -> Result<(), String> {
    step(&app, 5, "Preparing files…");
    #[cfg(target_os = "linux")]
    {
        let deb = unpack("android-iphone-backup.deb")?;
        step(&app, 12, "Waiting for your password…");
        let marks = [
            ("Reading package lists", 25, "Checking your system…"),
            ("Building dependency tree", 32, "Checking your system…"),
            ("The following", 40, "Getting the phone drivers ready…"),
            ("Get:", 45, "Downloading the phone drivers…"),
            ("Unpacking", 62, "Copying the app…"),
            ("Setting up", 82, "Setting up…"),
            ("Processing triggers", 93, "Adding it to the app menu…"),
        ];
        let r = run_with_steps(
            &app,
            Command::new("pkexec").args(["apt-get", "install", "-y", "--reinstall"]).arg(&deb).env("DEBIAN_FRONTEND", "noninteractive"),
            &marks,
        );
        let _ = std::fs::remove_dir_all(deb.parent().unwrap());
        r?;
    }
    #[cfg(target_os = "windows")]
    {
        let exe = unpack("android-iphone-backup-setup.exe")?;
        step(&app, 30, "Installing… this takes a moment");
        let status = Command::new(&exe).arg("/S").status().map_err(|e| e.to_string())?;
        let _ = std::fs::remove_dir_all(exe.parent().unwrap());
        if !status.success() {
            return Err("The app setup did not finish. Try again, or restart the computer first.".into());
        }
        step(&app, 90, "Adding it to the Start menu…");
        if win_exe().is_none() {
            return Err("Setup finished, but the app was not found where expected.".into());
        }
        // remove the copy installed under the app's earlier name (its settings are kept)
        if let Some(old) = old_win_dir() {
            step(&app, 95, "Removing the old version…");
            let _ = Command::new(old.join("uninstall.exe")).arg("/S").status();
        }
    }
    step(&app, 100, "Done");
    Ok(())
}

#[tauri::command(async)]
fn uninstall(app: AppHandle) -> Result<(), String> {
    step(&app, 10, "Waiting for your password…");
    #[cfg(target_os = "linux")]
    {
        let marks = [("Removing", 60, "Removing the app…"), ("Processing triggers", 90, "Cleaning up the app menu…")];
        let pkgs: Vec<&str> = [PKG, OLD_PKG]
            .into_iter()
            .filter(|p| Command::new("dpkg-query").args(["-W", p]).output().map(|o| o.status.success()).unwrap_or(false))
            .collect();
        run_with_steps(&app, Command::new("pkexec").args(["apt-get", "remove", "-y"]).args(&pkgs), &marks)?;
    }
    #[cfg(target_os = "windows")]
    {
        step(&app, 30, "Removing the app…");
        let un = win_dir()
            .map(|d| d.join("uninstall.exe"))
            .filter(|p| p.exists())
            .or_else(|| old_win_dir().map(|d| d.join("uninstall.exe")))
            .ok_or("The app's uninstaller was not found.")?;
        let st = Command::new(&un).arg("/S").status().map_err(|e| e.to_string())?;
        if !st.success() {
            return Err("The uninstaller did not finish.".into());
        }
        // the NSIS uninstaller copies itself and returns at once: wait for it
        for _ in 0..60 {
            if win_exe().is_none() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
    }
    step(&app, 100, "Removed");
    Ok(())
}

#[tauri::command]
fn launch() -> Result<(), String> {
    #[cfg(target_os = "linux")]
    let r = Command::new("setsid").arg("android-iphone-backup").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
    #[cfg(target_os = "windows")]
    let r = match win_exe() {
        Some(p) => Command::new(p).spawn(),
        None => return Err("The app was not found.".into()),
    };
    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    let r: std::io::Result<std::process::Child> = Err(std::io::Error::other("not supported"));
    r.map(|_| ()).map_err(|e| e.to_string())
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![info, install, uninstall, launch])
        .run(tauri::generate_context!())
        .expect("error while running setup");
}
