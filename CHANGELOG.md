# Changelog

Every version of Photo Backup. The newest is at the top.
Version numbers follow MAJOR.MINOR.PATCH: a bigger MINOR adds features, a bigger PATCH only fixes things.

## [1.6.0] - 2026-12-28

### Added
- **Free up space on the phone.** In Library, press **Select** (or **Free up phone**). Photos still on the phone get a phone badge. Tap, drag across, Shift-click or select a whole month, then **Delete from phone**.
  - Only files whose backup copy is complete can be deleted: same name and size, and the app reads the whole backup copy back right before deleting the phone copy. Anything it is not sure about stays on the phone.
  - A clear list of what will be deleted, and nothing happens until you tick "I understand".
  - Android (File transfer or USB debugging): deleted by the app. iPhone: Apple only lets the iPhone itself delete photos properly, so the app shows exactly what is backed up and how to delete it in Photos.
  - Your backup is never touched.

### Fixed
- Videos in the viewer: the sound no longer starts before the picture and the picture no longer freezes at the start. The video starts once enough of it is loaded.

## [1.5.2] - 2026-12-28

### Fixed
- Windows, Android: the Windows "Copying…" window no longer pops up for every file. The app now reads each file straight from the phone itself, and its own progress bar shows it.
- Reading the list of files on the phone now shows a live count ("Counting files on the phone… 120"), and it is faster.
- The green tick at the end of a backup now sits in the middle of the circle.

## [1.5.1] - 2026-12-28

### Fixed
- Windows, Android: the backup stopped with "Could not read the phone (OSError)" when the phone gave a file without a date. Such files now take their date from the file name, and one odd file can no longer stop the backup.
- Error details from the phone are now shown in Activity, to make problems easier to find.

## [1.5.0] - 2026-12-28

### Changed
- **New name: Android & iPhone Backup.** Installing it replaces the old "iPhone Photo Backup"; your settings are kept.
- **Android works without developer options.** The phone only needs to be set to **File transfer** (the USB notification on the phone), the same as copying files in File Explorer. USB debugging is still there as an advanced choice in Settings.
- **Everything is included.** Python and every library come inside the installer, so nothing has to be downloaded or installed by hand. (Windows iPhone users still need Apple's free "Apple Devices" driver, which Apple doesn't allow to be bundled; the app has a button for it.)
- Video thumbnails in the Library are now made by the app window itself, which makes the installer much smaller.

## [1.4.1] - 2026-12-28

### Fixed
- Windows installers now build (the Windows icon was missing from the app settings).
- First release with both Windows and Linux installers.

## [1.4.0] - 2026-12-28

### Added
- **Android phones.** A new iPhone / Android switch at the top of the Backup page. Android uses USB debugging; the app downloads Google's Android tools by itself and shows the steps to turn USB debugging on.
- **Photo and video viewer** in Library: your backed-up photos by month, with search, filters (photos, videos, edited), tile size, jump to month, a full-screen viewer with arrows, slideshow, details panel and video playback. iPhone HEIC photos are shown too.
- **Clear folder choice.** Pick a place (This computer or a drive), then press "Choose folder…" to pick the exact folder. Clicking a place opens the folder chooser right there.
- iPhone and Android each keep their own backup folder, so they never mix.

### Changed
- The tour now covers Android, the folder chooser and the viewer.

## [1.3.0] - 2026-12-27

### Added
- Welcome tour for new users (8 steps, can be opened again from the ? button).
- Dark, animated setup program for Windows and Linux, with Update, Repair and Remove.

## [1.2.0] - 2026-12-27

### Added
- Finds earlier backups on this computer and on drives, and compares the phone with them automatically.
- Save to This computer as well as to drives.
- Animations and a layout that fits every window size.

### Changed
- Simpler, cleaner design.

## [1.0.0] - 2026-12-26

### Added
- First version: copy every photo and video from an iPhone to a drive, by Year / Month, with progress, stop and continue, compare, reports, history, light and dark themes.
