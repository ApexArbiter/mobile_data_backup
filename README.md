# Android & iPhone Backup

A desktop app for **Windows and Linux** that copies every photo and video from an **iPhone or
Android phone** to a USB drive or this computer, straight over the cable. It only **reads** from
the phone and never deletes anything.

**Download:** open **Releases** on the right side of this GitHub page and pick the newest version.
Take `Android-iPhone-Backup-Setup-…-windows-x64.exe` on Windows, or `Android-iPhone-Backup-Setup-…-linux-x64` on Linux.
Everything it needs is inside: no Python or libraries to install.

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
`src-tauri/engine/iphone_engine.py` with a **Python packed inside the app** (`src-tauri/python/`,
made by `scripts/bundle_python.py` from python-build-standalone, with all libraries already installed).
- **iPhone:** pymobiledevice3 (Apple's AFC service, the same one the Photos import uses). The phone only asks "Trust this computer?".
- **Android (normal):** File transfer (MTP), no developer options. Linux reads the phone through the desktop's
  phone support (gvfs); Windows reads it through "This PC", like File Explorer. Reads `DCIM`, `Pictures` and `Movies`.
- **Android (advanced, optional):** USB debugging with Google's `adb`, downloaded by the app when chosen.
- **Viewer:** Pillow and pillow-heif make photo thumbnails into the app's cache folder; the window makes video thumbnails.

## Needs
- **Linux:** `usbmuxd`, `udisks2`, `gvfs-backends`, `gvfs-fuse` (the installer adds them; most desktops have them already).
- **Windows, iPhone only:** Apple's free **Apple Devices** app (Microsoft Store), which has the iPhone USB driver.
  Apple doesn't allow it to be bundled; the app shows a button that opens it.
- **Android phone:** set the USB connection to **File transfer** and unlock the phone.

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
python3 scripts/bundle_python.py   # packs Python and the libraries into src-tauri/python
sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev
cargo install tauri-cli --version "^2"
cd src-tauri && cargo tauri build
```
Then the setup program: copy `src-tauri/target/release/bundle/deb/*.deb` to `setup/src-tauri/payload/app.deb`
and run `cargo tauri build --no-bundle` in `setup/src-tauri`.

Develop: `cd src-tauri && cargo tauri dev`.
