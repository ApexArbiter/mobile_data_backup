//! iPhone Photo Backup: the Rust side.
//! It finds drives, sets up the Python engine, runs it and passes its JSON messages to the window.
//! Nothing here deletes files on the phone or on the drive.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use tauri::{path::BaseDirectory, AppHandle, Emitter, Manager, State};

/// The iPhone library version the copy was tested with.
const PHONE_LIB: &str = "pymobiledevice3==11.83.2";

/// Process id of the copy that is running now, if any.
#[derive(Default)]
struct Running(Mutex<Option<u32>>);

/// Which kind of phone the app works with now: "iphone" or "android",
/// and for Android the way to reach it: "mtp" (normal File transfer) or "adb" (USB debugging).
struct Source(Mutex<String>);
struct AndroidMode(Mutex<String>);

/// The thumbnail helper for the photo viewer (kept running while the app is open).
#[derive(Default)]
struct ThumbD(Mutex<Option<(std::process::Child, std::process::ChildStdin)>>);

/// Libraries for the photo viewer: pictures, iPhone HEIC photos, video frames.
const VIEWER_LIBS: [&str; 2] = ["pillow", "pillow-heif"];

fn android_dir() -> PathBuf {
    env_dir().join("android")
}

/// adb: the copy this app downloaded, or one already on the computer.
fn adb_path() -> Option<PathBuf> {
    let own = android_dir().join("platform-tools").join(if cfg!(windows) { "adb.exe" } else { "adb" });
    if own.exists() {
        return Some(own);
    }
    let sys = if cfg!(windows) { "adb.exe" } else { "adb" };
    std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths).map(|d| d.join(sys)).find(|p| p.is_file())
    })
}

fn thumb_cache() -> PathBuf {
    dirs::cache_dir().unwrap_or_else(std::env::temp_dir).join("iphone-photo-backup").join("thumbs")
}

fn env_dir() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("iphone-copy-tool")
}

/// The Python packed inside the app (set at start), with every library already in it.
static BUNDLED_PY: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

fn bundled_python() -> Option<&'static PathBuf> {
    BUNDLED_PY.get().filter(|p| p.exists())
}

fn env_python() -> PathBuf {
    if let Some(p) = bundled_python() {
        return p.clone();
    }
    if cfg!(windows) {
        env_dir().join("Scripts").join("python.exe")
    } else {
        env_dir().join("bin").join("python")
    }
}

fn system_python() -> &'static str {
    if cfg!(windows) {
        "python"
    } else {
        "python3"
    }
}

fn quiet(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

fn engine_path(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(p) = app
        .path()
        .resolve("engine/iphone_engine.py", BaseDirectory::Resource)
    {
        if p.exists() {
            return Ok(p);
        }
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("engine/iphone_engine.py");
    if dev.exists() {
        Ok(dev)
    } else {
        Err("The copy engine file is missing from the app.".into())
    }
}

fn ok(cmd: &mut Command) -> bool {
    quiet(cmd)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// Run the engine, send each JSON line it prints to the window as `event`,
/// and return (exit code, last JSON message, last lines of its error output).
fn run_engine(
    app: &AppHandle,
    args: &[String],
    event: &str,
    running: Option<&Running>,
) -> Result<(i32, Option<Value>, String), String> {
    let engine = engine_path(app)?;
    let mut pre: Vec<String> = vec![];
    let src = app.state::<Source>().0.lock().unwrap().clone();
    if src == "android" {
        pre.extend(["--source".into(), "android".into()]);
        let mode = app.state::<AndroidMode>().0.lock().unwrap().clone();
        pre.extend(["--android-mode".into(), mode]);
        if let Some(a) = adb_path() {
            pre.extend(["--adb".into(), a.to_string_lossy().to_string()]);
        }
    }
    let mut child = quiet(
        Command::new(env_python())
            .arg("-I")
            .arg(&engine)
            .args(&pre)
            .args(args)
            .env("PYTHONUNBUFFERED", "1")
            .env("PYTHONIOENCODING", "utf-8")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped()),
    )
    .spawn()
    .map_err(|e| format!("Could not start the copy engine: {e}"))?;

    if let Some(r) = running {
        *r.0.lock().unwrap() = Some(child.id());
    }

    let stderr = child.stderr.take().unwrap();
    let err_tail = Arc::new(Mutex::new(VecDeque::<String>::new()));
    let err_tail2 = err_tail.clone();
    let err_thread = std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            let mut t = err_tail2.lock().unwrap();
            t.push_back(line);
            if t.len() > 15 {
                t.pop_front();
            }
        }
    });

    let mut last = None;
    for line in BufReader::new(child.stdout.take().unwrap())
        .lines()
        .map_while(Result::ok)
    {
        if let Ok(v) = serde_json::from_str::<Value>(&line) {
            let _ = app.emit(event, &v);
            last = Some(v);
        }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    let _ = err_thread.join();
    if let Some(r) = running {
        *r.0.lock().unwrap() = None;
    }
    let tail = err_tail.lock().unwrap().iter().cloned().collect::<Vec<_>>().join("\n");
    Ok((status.code().unwrap_or(-1), last, tail))
}

// ------------------------------------------------------------------ setup

#[derive(Serialize)]
struct EnvStatus {
    os: &'static str,
    python: bool,
    venv: bool,
    usbmuxd: bool,
    engine_ready: bool,
    /// Python ready to run the engine (enough for Android)
    python_ready: bool,
    adb: bool,
    viewer_ready: bool,
    /// Linux: udev rules that let a normal user talk to Android phones
    android_rules: bool,
    /// Python and all libraries came inside the app
    bundled: bool,
    /// Android File transfer can be used (Windows needs comtypes)
    android_ready: bool,
    /// Windows: Apple's iPhone driver (Apple Devices or iTunes) is installed
    apple_driver: bool,
}

/// Windows: the Apple Mobile Device service comes with "Apple Devices" or iTunes.
fn apple_driver_present() -> bool {
    if !cfg!(windows) {
        return true;
    }
    let svc = quiet(Command::new("sc").args(["query", "Apple Mobile Device Service"]))
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if svc {
        return true;
    }
    // Apple Devices from the Store runs its own service instead
    quiet(Command::new("powershell").args([
        "-NoProfile",
        "-Command",
        "if (Get-AppxPackage -Name AppleInc.AppleDevices) { exit 0 } else { exit 1 }",
    ]))
    .output()
    .map(|o| o.status.success())
    .unwrap_or(false)
}

/// Windows: open the Microsoft Store page of Apple Devices (Apple's free iPhone driver).
#[tauri::command]
fn get_apple_driver() -> Result<(), String> {
    if !cfg!(windows) {
        return Ok(());
    }
    quiet(Command::new("cmd").args(["/C", "start", "", "ms-windows-store://pdp/?ProductId=9NP83LWLPZ9K"]))
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn env_check() -> EnvStatus {
    let bundled = bundled_python().is_some();
    let python = bundled || ok(Command::new(system_python()).arg("--version"));
    let venv = cfg!(windows)
        || bundled
        || env_python().exists()
        || (python && ok(Command::new(system_python()).args(["-c", "import ensurepip"])));
    let usbmuxd = if cfg!(target_os = "linux") {
        ["/usr/sbin/usbmuxd", "/usr/bin/usbmuxd", "/sbin/usbmuxd"]
            .iter()
            .any(|p| Path::new(p).exists())
    } else {
        true
    };
    let python_ready = env_python().exists();
    let engine_ready = python_ready && ok(Command::new(env_python()).args(["-I", "-c", "import pymobiledevice3"]));
    let viewer_ready = python_ready && ok(Command::new(env_python()).args(["-I", "-c", "import PIL, pillow_heif"]));
    let android_rules = !cfg!(target_os = "linux")
        || ["/usr/lib/udev/rules.d/51-android.rules", "/lib/udev/rules.d/51-android.rules", "/etc/udev/rules.d/51-android.rules"]
            .iter()
            .any(|p| Path::new(p).exists());
    let android_ready = python_ready
        && (if cfg!(windows) {
            ok(Command::new(env_python()).args(["-I", "-c", "import comtypes"]))
        } else {
            true
        });
    let apple_driver = !cfg!(windows) || apple_driver_present();
    EnvStatus {
        bundled,
        android_ready,
        apple_driver,
        os: std::env::consts::OS,
        python,
        venv,
        usbmuxd,
        engine_ready,
        python_ready,
        adb: adb_path().is_some(),
        viewer_ready,
        android_rules,
    }
}

/// Linux only: install usbmuxd and python3-venv. pkexec shows the system's own password window.
#[tauri::command(async)]
fn install_system_deps() -> Result<String, String> {
    if !cfg!(target_os = "linux") {
        return Err("Only needed on Linux.".into());
    }
    let out = Command::new("pkexec")
        .args(["apt-get", "install", "-y", "usbmuxd", "python3-venv"])
        .output()
        .map_err(|e| format!("Could not ask for the password ({e}). In a terminal run: sudo apt install usbmuxd python3-venv"))?;
    if out.status.success() {
        Ok("Installed. If the iPhone was already plugged in, unplug it and plug it in again.".into())
    } else {
        let err = String::from_utf8_lossy(&out.stderr);
        Err(format!(
            "Install did not finish. In a terminal run: sudo apt install usbmuxd python3-venv\n{}",
            err.lines().last().unwrap_or("")
        ))
    }
}

/// Make the private Python environment and install the iPhone library and the viewer libraries.
#[tauri::command(async)]
fn setup_engine(app: AppHandle) -> Result<(), String> {
    let mut pkgs = vec![PHONE_LIB];
    pkgs.extend(VIEWER_LIBS);
    if cfg!(windows) {
        pkgs.push("comtypes");
    }
    pip_install(&app, &pkgs, "the iPhone and photo viewer libraries")
}

/// Only the photo viewer libraries (for an install made before the viewer existed).
#[tauri::command(async)]
fn setup_viewer(app: AppHandle) -> Result<(), String> {
    pip_install(&app, &VIEWER_LIBS, "the photo viewer libraries")
}

fn pip_install(app: &AppHandle, pkgs: &[&str], what: &str) -> Result<(), String> {
    let log = |s: &str| {
        let _ = app.emit("setup-log", s);
    };
    if !env_python().exists() {
        log("Making a private Python environment...");
        let out = quiet(Command::new(system_python()).args(["-m", "venv"]).arg(env_dir()))
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(format!(
                "Could not make the Python environment: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
    }
    log(&format!("Downloading {what} ({})...", pkgs.join(", ")));
    let mut child = quiet(
        Command::new(env_python())
            .args(["-m", "pip", "install", "--disable-pip-version-check", "--progress-bar", "off"])
            .args(pkgs)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped()),
    )
    .spawn()
    .map_err(|e| e.to_string())?;
    let stderr = child.stderr.take().unwrap();
    let app2 = app.clone();
    let t = std::thread::spawn(move || {
        let mut last = String::new();
        for l in BufReader::new(stderr).lines().map_while(Result::ok) {
            let _ = app2.emit("setup-log", &l);
            last = l;
        }
        last
    });
    for l in BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok) {
        log(&l);
    }
    let st = child.wait().map_err(|e| e.to_string())?;
    let last = t.join().unwrap_or_default();
    if st.success() {
        log("Ready.");
        Ok(())
    } else {
        Err(format!("Download failed. Check the internet connection. {last}"))
    }
}

// ------------------------------------------------------------------ phone kind + Android tools

#[tauri::command]
fn set_source(
    source: State<'_, Source>,
    amode: State<'_, AndroidMode>,
    running: State<'_, Running>,
    kind: String,
    mode: Option<String>,
) -> Result<(), String> {
    if running.0.lock().unwrap().is_some() {
        return Err("Wait until the backup is finished.".into());
    }
    *source.0.lock().unwrap() = if kind == "android" { "android".into() } else { "iphone".into() };
    *amode.0.lock().unwrap() = if mode.as_deref() == Some("adb") { "adb".into() } else { "mtp".into() };
    Ok(())
}

/// Download Google's Android platform-tools (adb) into the app's own folder. No password needed.
#[tauri::command(async)]
fn setup_android(app: AppHandle) -> Result<(), String> {
    if !env_python().exists() {
        return Err("Set up the app first (one-time setup at the top).".into());
    }
    let args = vec!["get-adb".to_string(), "--dir".into(), android_dir().to_string_lossy().to_string()];
    let (code, last, err) = run_engine(&app, &args, "android-setup", None)?;
    if code == 0 && adb_path().is_some() {
        Ok(())
    } else {
        Err(last
            .and_then(|v| v["text"].as_str().map(String::from))
            .unwrap_or_else(|| format!("Download failed. {err}")))
    }
}

/// Linux: the rules that let a normal user talk to Android phones over USB.
#[tauri::command(async)]
fn install_android_rules() -> Result<String, String> {
    if !cfg!(target_os = "linux") {
        return Err("Only needed on Linux.".into());
    }
    let out = Command::new("pkexec")
        .args(["apt-get", "install", "-y", "android-sdk-platform-tools-common"])
        .output()
        .map_err(|e| format!("Could not ask for the password ({e})."))?;
    if out.status.success() {
        Ok("Installed. Unplug the phone and plug it in again.".into())
    } else {
        Err(format!(
            "Install did not finish. In a terminal run: sudo apt install android-sdk-platform-tools-common\n{}",
            String::from_utf8_lossy(&out.stderr).lines().last().unwrap_or("")
        ))
    }
}

// ------------------------------------------------------------------ photo viewer

#[derive(Serialize)]
struct MediaItem {
    path: String,
    name: String,
    size: u64,
    /// seconds since 1970 (the photo's date: the copy keeps the phone's file date)
    time: u64,
    kind: &'static str,
    edited: bool,
}

const PHOTO_EXT: [&str; 11] = ["jpg", "jpeg", "heic", "heif", "png", "gif", "webp", "dng", "tif", "tiff", "bmp"];
const VIDEO_EXT: [&str; 6] = ["mov", "mp4", "m4v", "3gp", "avi", "hevc"];

/// Every photo and video in a backup folder, newest first. Lets the window show files from it.
#[tauri::command(async)]
fn list_media(app: AppHandle, dir: String) -> Result<Vec<MediaItem>, String> {
    let root = PathBuf::from(&dir);
    if !root.is_dir() {
        return Err("This folder does not exist (yet).".into());
    }
    let _ = app.asset_protocol_scope().allow_directory(&root, true);
    let mut out = Vec::new();
    let mut stack = vec![root];
    while let Some(d) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let Ok(t) = e.file_type() else { continue };
            let name = e.file_name().to_string_lossy().to_string();
            if t.is_dir() {
                if !name.starts_with('.') && !name.starts_with('$') {
                    stack.push(e.path());
                }
                continue;
            }
            let ext = Path::new(&name).extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
            let kind = if PHOTO_EXT.contains(&ext.as_str()) {
                "photo"
            } else if VIDEO_EXT.contains(&ext.as_str()) {
                "video"
            } else {
                continue;
            };
            let Ok(m) = e.metadata() else { continue };
            let time = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
            out.push(MediaItem {
                edited: name.contains(" (edited)"),
                path: e.path().to_string_lossy().to_string(),
                name,
                size: m.len(),
                time,
                kind,
            });
        }
    }
    out.sort_by(|a, b| b.time.cmp(&a.time).then_with(|| a.name.cmp(&b.name)));
    Ok(out)
}

/// Ask for thumbnails (or a big preview, px > 1000). Answers arrive as "thumb-event".
#[tauri::command(async)]
fn thumbs(app: AppHandle, td: State<'_, ThumbD>, paths: Vec<String>, px: Option<u32>) -> Result<(), String> {
    use std::io::Write;
    let mut g = td.0.lock().unwrap();
    let alive = g.as_mut().map(|(c, _)| matches!(c.try_wait(), Ok(None))).unwrap_or(false);
    if !alive {
        let cache = thumb_cache();
        let _ = std::fs::create_dir_all(&cache);
        let _ = app.asset_protocol_scope().allow_directory(&cache, true);
        let engine = engine_path(&app)?;
        let mut child = quiet(
            Command::new(env_python())
                .arg("-I")
                .arg(&engine)
                .args(["thumbd", "--cache"])
                .arg(&cache)
                .env("PYTHONUNBUFFERED", "1")
                .env("PYTHONIOENCODING", "utf-8")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null()),
        )
        .spawn()
        .map_err(|e| format!("Could not start the photo viewer helper: {e}"))?;
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let app2 = app.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Ok(v) = serde_json::from_str::<Value>(&line) {
                    let _ = app2.emit("thumb-event", &v);
                }
            }
        });
        *g = Some((child, stdin));
    }
    let (_, stdin) = g.as_mut().unwrap();
    let px = px.unwrap_or(360).clamp(64, 4096);
    let mut buf = String::new();
    if paths.is_empty() {
        buf.push_str("{\"clear\":true}\n");
    }
    for p in paths {
        buf.push_str(&json!({ "path": p, "px": px }).to_string());
        buf.push('\n');
    }
    stdin.write_all(buf.as_bytes()).and_then(|_| stdin.flush()).map_err(|e| {
        *g = None;
        format!("The photo viewer helper stopped: {e}")
    })
}

// ------------------------------------------------------------------ iPhone

#[tauri::command(async)]
fn device_info(app: AppHandle) -> Result<Value, String> {
    let (_, last, err) = run_engine(&app, &["info".into()], "device-event", None)?;
    last.ok_or_else(|| format!("No answer from the copy engine. {err}"))
}

#[tauri::command(async)]
fn pair_device(app: AppHandle) -> Result<Value, String> {
    let (_, last, err) = run_engine(&app, &["pair".into()], "pair-event", None)?;
    last.ok_or_else(|| format!("No answer from the copy engine. {err}"))
}

// ------------------------------------------------------------------ drives

#[derive(Serialize)]
struct Drive {
    mount: String,
    label: String,
    device: String,
    fs: String,
    total: u64,
    free: u64,
    removable: bool,
    read_only: bool,
    /// "drive" for a USB drive, "computer" for a folder on this computer
    kind: String,
}

#[tauri::command(async)]
fn list_drives() -> Vec<Drive> {
    let disks = sysinfo::Disks::new_with_refreshed_list();
    let mut out: Vec<Drive> = disks
        .iter()
        .filter_map(|d| {
            let mount = d.mount_point().to_string_lossy().to_string();
            let external = if cfg!(target_os = "linux") {
                mount.starts_with("/media/") || mount.starts_with("/run/media/") || mount.starts_with("/mnt/")
            } else {
                true
            };
            if !(external || d.is_removable()) || d.total_space() == 0 {
                return None;
            }
            let label = Path::new(&mount)
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| mount.clone());
            Some(Drive {
                label,
                device: d.name().to_string_lossy().to_string(),
                fs: d.file_system().to_string_lossy().to_string(),
                total: d.total_space(),
                free: d.available_space(),
                removable: d.is_removable() || external,
                read_only: d.is_read_only(),
                kind: "drive".into(),
                mount,
            })
        })
        .collect();
    out.sort_by(|a, b| a.mount.cmp(&b.mount));
    out.dedup_by(|a, b| a.mount == b.mount);
    // "This computer": the user's Pictures folder (or home), on whatever disk holds it
    if let Some(home) = dirs::picture_dir().filter(|p| p.is_dir()).or_else(dirs::home_dir) {
        let hs = home.to_string_lossy().to_string();
        if let Some(d) = disks
            .iter()
            .filter(|d| home.starts_with(d.mount_point()))
            .max_by_key(|d| d.mount_point().as_os_str().len())
        {
            out.insert(0, Drive {
                mount: hs,
                label: "This computer".into(),
                device: d.name().to_string_lossy().to_string(),
                fs: d.file_system().to_string_lossy().to_string(),
                total: d.total_space(),
                free: d.available_space(),
                removable: false,
                read_only: d.is_read_only(),
                kind: "computer".into(),
            });
        }
    }
    out
}

// ------------------------------------------------------------------ find old backups

#[derive(Serialize, Default)]
struct Found {
    path: String,
    files: u64,
    bytes: u64,
    /// newest file time, seconds since 1970
    newest: u64,
    /// folder layout guessed from the folder names: ym, ymd, y
    layout: String,
    years: Vec<String>,
}

fn is_year(n: &str) -> bool {
    n.len() == 4 && n.chars().all(|c| c.is_ascii_digit()) && (n.starts_with("19") || n.starts_with("20"))
}
fn is_month(n: &str) -> bool {
    n.len() == 7 && is_year(&n[..4]) && &n[4..5] == "-" && n[5..].chars().all(|c| c.is_ascii_digit())
}
fn subdirs(p: &Path) -> Vec<(String, PathBuf)> {
    std::fs::read_dir(p)
        .map(|rd| {
            rd.flatten()
                .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
                .map(|e| (e.file_name().to_string_lossy().to_string(), e.path()))
                .collect()
        })
        .unwrap_or_default()
}
fn has_photo_files(p: &Path) -> bool {
    std::fs::read_dir(p)
        .map(|rd| {
            rd.flatten().take(400).any(|e| {
                let n = e.file_name().to_string_lossy().to_uppercase();
                n.starts_with("IMG_") || n.ends_with(".HEIC") || n.ends_with(".MOV")
            })
        })
        .unwrap_or(false)
}

/// Is this folder a backup made by this app (year folders with photo folders inside)?
fn backup_layout(p: &Path) -> Option<(String, Vec<String>)> {
    let mut years: Vec<String> = Vec::new();
    let mut layout = None;
    for (name, yp) in subdirs(p) {
        if !is_year(&name) {
            continue;
        }
        let months: Vec<_> = subdirs(&yp).into_iter().filter(|(n, _)| is_month(n)).collect();
        let l = if let Some((_, mp)) = months.first() {
            if subdirs(mp).iter().any(|(n, _)| n.len() == 10 && is_month(&n[..7])) { "ymd" } else { "ym" }
        } else if has_photo_files(&yp) {
            "y"
        } else {
            continue;
        };
        layout.get_or_insert(l);
        years.push(name);
    }
    years.sort();
    layout.map(|l| (l.to_string(), years))
}

fn skip_dir(name: &str) -> bool {
    name.starts_with('.')
        || name.starts_with('$')
        || matches!(name, "System Volume Information" | "node_modules" | "snap" | "proc" | "sys" | "Windows"
            | "Program Files" | "Program Files (x86)" | "ProgramData" | "AppData" | "Library")
}

fn folder_totals(p: &Path, f: &mut Found) {
    let mut stack = vec![p.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for e in rd.flatten() {
            let Ok(t) = e.file_type() else { continue };
            if t.is_dir() {
                stack.push(e.path());
            } else if t.is_file() {
                let name = e.file_name().to_string_lossy().to_string();
                if name.ends_with(".part") || name == "not-copied.csv" {
                    continue;
                }
                if let Ok(m) = e.metadata() {
                    f.files += 1;
                    f.bytes += m.len();
                    if let Ok(t) = m.modified() {
                        let s = t.duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
                        f.newest = f.newest.max(s);
                    }
                }
            }
        }
    }
}

/// Look through the given places (a few folders deep) for backups this app made before.
/// Only folder names and file sizes are read.
#[tauri::command(async)]
fn find_backups(roots: Vec<String>) -> Vec<Found> {
    let mut out: Vec<Found> = Vec::new();
    for root in roots {
        let mut queue = VecDeque::from([(PathBuf::from(&root), 0u32)]);
        let mut visited = 0u32;
        while let Some((dir, depth)) = queue.pop_front() {
            visited += 1;
            if visited > 4000 {
                break;
            }
            if let Some((layout, years)) = backup_layout(&dir) {
                let mut f = Found { path: dir.to_string_lossy().to_string(), layout, years, ..Default::default() };
                folder_totals(&dir, &mut f);
                if f.files > 0 {
                    out.push(f);
                }
                continue;
            }
            if depth < 4 {
                for (name, p) in subdirs(&dir) {
                    if !skip_dir(&name) && !is_year(&name) {
                        queue.push_back((p, depth + 1));
                    }
                }
            }
        }
    }
    out.sort_by(|a, b| b.newest.cmp(&a.newest));
    out
}

/// Files and size of one folder (for "already on this drive").
#[tauri::command(async)]
fn folder_info(path: String) -> Found {
    let p = PathBuf::from(&path);
    let mut f = Found { path, ..Default::default() };
    if let Some((layout, years)) = backup_layout(&p) {
        f.layout = layout;
        f.years = years;
    }
    if p.is_dir() {
        folder_totals(&p, &mut f);
    }
    f
}

// ------------------------------------------------------------------ copy

/// Options from the Settings page. Leaving one out keeps the engine's default.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Opts {
    layout: Option<String>,
    edited: Option<bool>,
    types: Option<Vec<String>>,
    workers: Option<u32>,
}

fn opt_args(o: &Opts) -> Vec<String> {
    let mut a = vec![];
    if let Some(l) = o.layout.as_deref().filter(|l| ["ym", "y", "ymd", "flat"].contains(l)) {
        a.extend(["--layout".into(), l.to_string()]);
    }
    if o.edited == Some(false) {
        a.push("--no-edited".into());
    }
    if let Some(t) = o.types.as_ref().filter(|t| !t.is_empty()) {
        a.extend(["--types".into(), t.join(",")]);
    }
    a
}

/// Keep the computer from sleeping while a copy runs (Linux: systemd-inhibit). Dropped = allowed again.
struct Awake(Option<std::process::Child>);
impl Awake {
    fn start(on: bool) -> Self {
        if !on || !cfg!(target_os = "linux") {
            return Awake(None);
        }
        Awake(
            Command::new("systemd-inhibit")
                .args(["--what=sleep:idle", "--who=iPhone Photo Backup", "--why=Copying photos", "sleep", "infinity"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .ok(),
        )
    }
}
impl Drop for Awake {
    fn drop(&mut self) {
        if let Some(c) = self.0.as_mut() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

#[tauri::command]
fn start_copy(
    app: AppHandle,
    running: State<'_, Running>,
    dest: String,
    mount: Option<String>,
    test: Option<u32>,
    opts: Option<Opts>,
    keep_awake: Option<bool>,
) -> Result<(), String> {
    if running.0.lock().unwrap().is_some() {
        return Err("A copy is already running.".into());
    }
    let opts = opts.unwrap_or_default();
    let mut args = vec!["copy".to_string(), "--dest".into(), dest];
    if let Some(m) = mount {
        args.extend(["--mount".into(), m]);
    }
    if let Some(n) = test.filter(|n| *n > 0) {
        args.extend(["--test".into(), n.to_string()]);
    }
    if let Some(w) = opts.workers {
        args.extend(["--workers".into(), w.clamp(1, 6).to_string()]);
    }
    args.extend(opt_args(&opts));
    // mark as running before the thread starts, so a double click cannot start two copies
    *running.0.lock().unwrap() = Some(0);
    let app2 = app.clone();
    let awake_on = keep_awake.unwrap_or(true);
    std::thread::spawn(move || {
        let _awake = Awake::start(awake_on);
        let state = app2.state::<Running>();
        let result = run_engine(&app2, &args, "copy-event", Some(&state));
        *state.0.lock().unwrap() = None;
        let msg = match result {
            Ok((code, _, err)) => json!({ "code": code, "stderr": err }),
            Err(e) => json!({ "code": -1, "stderr": e }),
        };
        let _ = app2.emit("copy-exit", msg);
    });
    Ok(())
}

/// Ask the copy to stop. It finishes cleanly: the unfinished file is not kept, finished files stay.
#[tauri::command]
fn stop_copy(running: State<'_, Running>) -> Result<(), String> {
    let pid = running.0.lock().unwrap().ok_or("Nothing is running.")?;
    if pid == 0 {
        return Err("Still starting, try again in a second.".into());
    }
    #[cfg(unix)]
    unsafe {
        libc::kill(pid as i32, libc::SIGINT);
    }
    #[cfg(windows)]
    {
        let _ = quiet(Command::new("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"])).status();
    }
    Ok(())
}

/// Media check: compare every file on the iPhone with the backup by name, size and date.
/// With `report_dir`, also write a CSV and an HTML report there.
#[tauri::command(async)]
fn verify_backup(
    app: AppHandle,
    dest: String,
    report_dir: Option<String>,
    opts: Option<Opts>,
) -> Result<Value, String> {
    let mut args = vec!["verify".to_string(), "--dest".into(), dest];
    if let Some(r) = report_dir.filter(|r| !r.trim().is_empty()) {
        args.extend(["--report-dir".into(), r]);
    }
    args.extend(opt_args(&opts.unwrap_or_default()));
    let (_, last, err) = run_engine(&app, &args, "verify-event", None)?;
    last.ok_or_else(|| format!("No answer from the copy engine. {err}"))
}

/// Summary of what is on the iPhone (counts and sizes by type, year and month). Copies nothing.
#[tauri::command(async)]
fn media_summary(app: AppHandle, opts: Option<Opts>) -> Result<Value, String> {
    let mut args = vec!["media".to_string()];
    args.extend(opt_args(&opts.unwrap_or_default()));
    let (_, last, err) = run_engine(&app, &args, "media-event", None)?;
    last.ok_or_else(|| format!("No answer from the copy engine. {err}"))
}

/// Free up space on the phone. Without `only`: a check, nothing is deleted; it returns which backed-up
/// files are still on the phone. With `only` (backup file paths the user confirmed): deletes the phone
/// copies of just those, each one only after its backup copy is read back completely.
#[tauri::command(async)]
fn phone_delete(
    app: AppHandle,
    running: State<'_, Running>,
    backup: String,
    only: Option<Vec<String>>,
) -> Result<Value, String> {
    let mut args = vec!["delete".to_string(), "--backup".into(), backup];
    let Some(list) = only else {
        let (_, last, err) = run_engine(&app, &args, "delete-event", None)?;
        return last.ok_or_else(|| format!("No answer from the copy engine. {err}"));
    };
    if running.0.lock().unwrap().is_some() {
        return Err("A copy is running. Wait until it has finished.".into());
    }
    let file = std::env::temp_dir().join(format!("abk-delete-{}.json", std::process::id()));
    std::fs::write(&file, serde_json::to_string(&list).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    args.extend(["--only".into(), file.to_string_lossy().to_string()]);
    *running.0.lock().unwrap() = Some(0);
    let result = run_engine(&app, &args, "delete-event", Some(&running));
    *running.0.lock().unwrap() = None;
    let _ = std::fs::remove_file(&file);
    let (_, last, err) = result?;
    last.ok_or_else(|| format!("No answer from the copy engine. {err}"))
}

#[tauri::command]
fn default_report_dir() -> String {
    dirs::document_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("iPhone Backup Reports")
        .to_string_lossy()
        .to_string()
}

/// Save text the window made (an export) to a file the person chose in the Save dialog.
#[tauri::command(async)]
fn save_text(path: String, text: String) -> Result<(), String> {
    std::fs::write(&path, text).map_err(|e| format!("Could not save {path}: {e}"))
}

// ------------------------------------------------------------------ finish

#[tauri::command(async)]
fn open_folder(path: String) -> Result<(), String> {
    let opener = if cfg!(windows) {
        "explorer"
    } else if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    Command::new(opener)
        .arg(&path)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Linux: find the block device for a mount point in /proc/mounts.
#[cfg(target_os = "linux")]
fn device_for(mount: &str) -> Option<String> {
    let text = std::fs::read_to_string("/proc/mounts").ok()?;
    text.lines().find_map(|l| {
        let mut it = l.split_whitespace();
        let dev = it.next()?;
        let mp = it.next()?.replace("\\040", " ").replace("\\011", "\t");
        (mp == mount && dev.starts_with("/dev/")).then(|| dev.to_string())
    })
}

/// Safely remove the drive: write everything out, unmount it, then power it off.
#[tauri::command(async)]
fn eject_drive(running: State<'_, Running>, mount: String) -> Result<String, String> {
    if running.0.lock().unwrap().is_some() {
        return Err("Stop the copy first.".into());
    }
    #[cfg(target_os = "linux")]
    {
        let dev = device_for(&mount).ok_or("This drive is not mounted any more.")?;
        let _ = Command::new("sync").status();
        let out = Command::new("udisksctl")
            .args(["unmount", "-b", &dev])
            .output()
            .map_err(|e| format!("Could not run udisksctl: {e}"))?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            if err.contains("busy") {
                return Err("Something is still using the drive: a terminal or file window that is open inside it. \
                            Close it (or type  cd ~  in the terminal) and try again."
                    .into());
            }
            return Err(format!("Could not unmount: {}", err.trim()));
        }
        let off = Command::new("udisksctl").args(["power-off", "-b", &dev]).output();
        if off.map(|o| o.status.success()).unwrap_or(false) {
            Ok("The drive is safely removed. You can unplug it now.".into())
        } else {
            Ok("The drive is unmounted. You can unplug it now.".into())
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = mount;
        Err("Use \"Safely Remove Hardware\" in the taskbar to eject the drive.".into())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(Running::default())
        .manage(Source(Mutex::new("iphone".into())))
        .manage(AndroidMode(Mutex::new("mtp".into())))
        .setup(|app| {
            let exe = if cfg!(windows) { "python/python.exe" } else { "python/bin/python3" };
            if let Ok(p) = app.path().resolve(exe, BaseDirectory::Resource) {
                let _ = BUNDLED_PY.set(p);
            }
            Ok(())
        })
        .manage(ThumbD::default())
        .on_window_event(|window, event| {
            // closing the window stops a running copy cleanly instead of leaving it running unseen
            if let tauri::WindowEvent::Destroyed = event {
                if let Some((mut c, _)) = window.state::<ThumbD>().0.lock().unwrap().take() {
                    let _ = c.kill();
                }
                let _ = stop_copy(window.state::<Running>());
            }
        })
        .invoke_handler(tauri::generate_handler![
            env_check,
            install_system_deps,
            setup_engine,
            device_info,
            pair_device,
            list_drives,
            set_source,
            get_apple_driver,
            setup_android,
            install_android_rules,
            setup_viewer,
            list_media,
            thumbs,
            find_backups,
            folder_info,
            start_copy,
            stop_copy,
            verify_backup,
            media_summary,
            phone_delete,
            default_report_dir,
            save_text,
            open_folder,
            eject_drive
        ])
        .run(tauri::generate_context!())
        .expect("error while running the app");
}

