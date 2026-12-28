# Photo Backup (iPhone & Android)

A desktop app for **Windows and Linux** that copies every photo and video from an **iPhone or
Android phone** to a USB drive or this computer, straight over the cable. It only **reads** from
the phone and never deletes anything.

**Download:** open **Releases** on the right side of this GitHub page and pick the newest version.
Take `PhotoBackup-Setup-…-windows-x64.exe` on Windows, or `PhotoBackup-Setup-…-linux-x64` on Linux.

## Features
- **iPhone and Android.** One switch at the top. Each phone kind keeps its own backup folder.
- **Choose exactly where to save:** This computer or a drive, then any folder with *Choose folder…*.
- **Finds earlier backups** on this computer and on drives, and compares: what is already saved and what is new.
  Files already copied are never copied again.
- Live progress: files, GB, percent, speed, time left. Stop at any time and continue later.
- Safe writes: each file goes to a `.part` file first and is checked before it gets its real name.
  Stops at once if the drive disconnects or gives a write error.
- **Library:** your backed-up photos and videos by month, with search, filters, a full-screen viewer,
  slideshow and video playback (iPhone HEIC photos too). Plus a summary of what is on the phone.
- Edited iPhone photos are copied too, next to the original as `NAME (edited).jpg`.
- Folder layouts: Year/Month, Year/Month/Day, Year only, or one folder.
- Compare & reports (CSV + HTML), history, activity log.
- Light, dark and automatic theme, accent colours, text size, a welcome tour.
- Dark, animated setup program for Windows and Linux.

## How it works
The window (HTML/JS in `ui/`) talks to Rust (`src-tauri/src/lib.rs`). Rust runs the engine
`src-tauri/engine/iphone_engine.py` in a private Python environment
(`~/.local/share/iphone-copy-tool` on Linux, `%LOCALAPPDATA%\iphone-copy-tool` on Windows),
which the app makes itself on first start.
- **iPhone:** pymobiledevice3 (Apple's AFC service, the same one the Photos import uses).
- **Android:** `adb` from Google's platform-tools (downloaded by the app into its own folder).
  Reads `DCIM`, `Pictures` and `Movies`.
- **Viewer:** Pillow, pillow-heif and PyAV make thumbnails into the app's cache folder.

## Needs
- **Linux:** `usbmuxd`, `python3`, `python3-venv`, `udisks2` (the installer adds them).
  Android also needs the USB rules `android-sdk-platform-tools-common` (the app offers to install them).
- **Windows:** Python 3 from python.org (tick "Add python.exe to PATH"). iPhone: **Apple Devices**
  from the Microsoft Store (or iTunes). Android: some phones need the maker's USB driver.
- **Android phone:** Developer options → USB debugging on, then tap *Allow* on the phone.

## Versions and releases
- The version is set in one go with `scripts/set-version.sh X.Y.Z`.
- What changed in each version is in [CHANGELOG.md](CHANGELOG.md).
- To publish a new version: add a `## [X.Y.Z] - date` section to `CHANGELOG.md`, then run
  ```bash
  scripts/release.sh X.Y.Z
  ```
  It sets the version, commits, tags `vX.Y.Z` and pushes. GitHub Actions then builds Windows and Linux
  and publishes a **Release** with all installers, notes and checksums.
- Every push to `main` also builds both; the files are on the run's page under **Actions → Artifacts**.

## Build on your own computer
Linux (Pop!_OS / Ubuntu):
```bash
sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev
cargo install tauri-cli --version "^2"
cd src-tauri && cargo tauri build
```
Then the setup program: copy `src-tauri/target/release/bundle/deb/*.deb` to `setup/src-tauri/payload/app.deb`
and run `cargo tauri build --no-bundle` in `setup/src-tauri`.

Develop: `cd src-tauri && cargo tauri dev`.
