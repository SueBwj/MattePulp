<picture>
  <source media="(prefers-color-scheme: dark)" srcset="showcase/home-en-dark.png">
  <img width="100%" src="showcase/home-en-light.png" alt="MattePulp · A softer screen for reading. The left side shows the original screen and the right side shows Classic Matte.">
</picture>

<p align="center">Original (left) · Classic Matte (right)</p>

<div align="center">

**[View releases](https://github.com/SueBwj/MattePulp/releases)** · [Choose a platform](#download) · [Offline paper studio](#offline-paper-studio) · [Usage](#usage) · [Build](#building-from-source) · [License](#license) · [简体中文](README.zh-CN.md)

</div>

# MattePulp

Add a paper texture to every display on Windows or macOS. Read, write and scroll in your usual apps. For web pages alone, try the standalone [Chrome extension](#chrome-extension). Linux support is experimental.

## Features

- **Eight papers, three tones.** Pair the fine grain of Classic Matte or the long fibers of Mulberry with Original, Light Warm or Warm Paper. Current desktop source builds support 0% to 100% strength (up to 30% opacity). [Compare the textures](#textures).
- **Click straight through.** The paper tiles seamlessly across displays, stays out of the window switcher and leaves keyboard focus in your app. Select text and switch windows as usual.
- **Start at sunset, pause for photos.** On Windows and macOS, launch at login and use a local schedule or sunset-to-sunrise rules. Exclude a photo editor to hide the paper while that window is active, or snooze it manually.
- **Native controls.** Windows uses Rust and Win32 and supports English and Simplified Chinese. The macOS app uses AppKit and needs no Accessibility or Screen Recording permissions. On first launch, choose the system language, Simplified Chinese, Traditional Chinese, English, Japanese, Korean, Spanish, French or German.

## Download

**macOS · Apple Silicon**　[Build locally](#macos-apple-silicon) and launch the app from the build directory. Choose the app language on first launch. The [new download page](https://suebwj.github.io/MattePulp/download.html) follows the browser language and enables downloads only after [signing and notarization](macos/README.md#distribution). The link below is an older public release.

| Platform | Release | Package |
|---|---|---|
| Windows (x64) | [v0.1.0](https://github.com/SueBwj/MattePulp/releases/tag/v0.1.0) | [Download ZIP](https://github.com/SueBwj/MattePulp/releases/download/v0.1.0/matte-pulp-v0.1.0-windows-x64.zip) |
| macOS (Apple Silicon) | [v0.1.1-macos.1](https://github.com/SueBwj/MattePulp/releases/tag/v0.1.1-macos.1) *(prerelease)* | [Download DMG](https://github.com/SueBwj/MattePulp/releases/download/v0.1.1-macos.1/matte-pulp-v0.1.1-macos.1-arm64.dmg) |

> **Note:** Prebuilt packages may lag behind `main` (build from source for the latest features such as tones, scheduling, and the macOS intensity slider). The macOS prerelease linked above is ad-hoc signed and not notarized.

- **Linux (experimental)** requires a composited desktop. Follow the [source build instructions](#building-from-source).

### Chrome extension

Public preview: [matte-pulp-chrome-v0.1.5.zip](https://github.com/SueBwj/MattePulp/releases/download/chrome-extension-v0.1.5/matte-pulp-chrome-v0.1.5.zip). The eight-language 0.1.6 candidate is local only. Run `python3 extension/package_upload.py WORKTREE` at the repository root to create `matte-pulp-chrome-v0.1.6.zip`. Extract either ZIP, enable Developer mode at `chrome://extensions`, choose **Load unpacked** and select the folder containing `manifest.json`. See the [installation guide](extension/README.md). See the [privacy policy](PRIVACY.md).

## Offline paper studio

Run `python3 -m http.server 8000 --bind 127.0.0.1` at the repository root and open the [local home page](http://127.0.0.1:8000/). Drag the divider or use the arrow keys to compare the original with the paper. The preview scale runs from 0% to 100%, with 100% corresponding to 30% opacity.

Run `node studio/build.mjs` with Node.js 22+ and open `target/MattePulp.html`. The Chinese-language studio works offline. Edit the sample text, try a dark background or drag the divider to compare views. Choose from eight papers and three tones. The strength slider runs from 0% to 100% in steps of one percentage point. At 50%, the exported `intensity` is `15`. At 100%, it is `30`.

When local storage is available, the studio remembers the selected paper, tone and strength, along with each paper’s saved finish. Unsaved finish previews and edits to the sample text disappear on reload. The Chrome extension stores its preferences separately.

To keep schedules, exclusions and other desktop settings, import this device’s existing `settings.json` before exporting the full configuration. If you reload the page, import the file again. Quit the desktop app, back up the previous file, replace it and relaunch. Keep the export private if it includes coordinates or exclusions.

## Usage

- **Windows:** Extract the archive and run the executable (`sue-paper.exe` in v0.1.0, `matte-pulp.exe` in source builds). Right-click the system tray icon to configure textures, tones, intensity, snooze, app exclusions, and scheduling. Settings are stored in `%APPDATA%\Sue-Paper\settings.json`.
- **macOS:** Open the `.dmg` and launch **MattePulp**. Click the menu bar icon to adjust settings (including a Paper Settings panel for texture, tone and a live 0% to 100% slider in source builds). Settings are stored in `~/Library/Application Support/Sue-Paper/settings.json`. See [macOS notes](macos/README.md#display-behavior) for display behavior details.

- **Linux source build** saves paper, tone and intensity immediately. An existing `intensity` of `20` displays as 67% and stays at `20` until you move the slider.
  - Preview a finish for each paper. **Save finishes** saves all drafts. **Cancel** or Esc discards them without undoing paper, tone or intensity changes.
  - Pause for 5 or 15 minutes or resume early. The timer never turns the overlay back on after you switch it off manually. Minimize to keep running or close to quit and end the timer.
  - Settings live in `$XDG_CONFIG_HOME/MattePulp/settings.json`, normally under `~/.config/MattePulp/`. If a paper is unknown, the app uses the default paper and backs up the original file as a `.bak` before the first save. Scheduling, exclusions and launch at login are available on Windows and macOS only.
- **Windows source build** previews the highlighted texture, tone or intensity before selection. Escape cancels the preview. All desktops use one-percentage-point intensity steps.

### Textures

| Texture | ID | Look & Feel |
|---|---|---|
| **Classic Matte** | `ClassicMatte` | Clean, soft grain for everyday reading |
| **Whisper Weave** | `WhisperWeave` | Fine woven texture that softens bright UIs |
| **Sunbaked Parchment** | `Parchment` | Warm tone with heavier paper grain |
| **Vellum Mist** | `VellumMist` | Subtle, lightweight matte haze |
| **Rice Paper** | `RicePaper` | Fine fibers on a light ground |
| **Cotton Rag** | `CottonRag` | Cool, pebbled relief |
| **Bamboo Laid** | `BambooLaid` | Horizontal laid lines and faint verticals |
| **Mulberry** | `Mulberry` | Long curved fibers on a warm base |

### Automation

- **Schedule & Sunset:** Enable a daily `HH:mm` window, local sunset-to-sunrise coverage (estimated via [NOAA solar equations](https://gml.noaa.gov/grad/solcalc/solareqns.PDF) using locally stored coordinates), or both. Manual disable, snooze, and app exclusions always take priority.
- **Launch at Login:** Toggle directly from the tray or menu bar. On Windows, place the executable in a permanent directory before enabling.

## Building from Source

### Linux (experimental)

Build the native library and resources with Rust stable on the target Linux architecture. Run with Python 3.9+, GTK 3, PyGObject and Pycairo on composited X11. On Ubuntu install `python3-gi python3-gi-cairo gir1.2-gtk-3.0 librsvg2-common shared-mime-info adwaita-icon-theme`. Wayland requires a layer-shell compositor and `gir1.2-gtklayershell-0.1`. Unsupported desktops disable overlay controls. The offline studio and Chrome extension remain usable.

Safe saving requires a kernel and settings filesystem that support both exclusive creation and atomic exchange via `renameat2`. If libc lacks this function (for example, on Alpine with musl), the build uses a C compiler and the target system headers to provide it. Build on the target system. If these operations are unavailable, the app reports the error and leaves the existing settings intact.

Updating an existing file also requires Linux read leases (`F_SETLEASE`). Close any editor holding the file open for writing and retry. If the file changed, reopen the app. If a save or rollback leaves a `settings.json.*.conflict` file, the panel shows its path across retries and restarts. Compare it with `settings.json` and move it elsewhere after recovery. Leave recovery files untouched while a save is in progress. The app checks for open writers on the displaced file, but cannot prevent another process from replacing or removing directory entries.

```sh
./build-linux.sh
./target/linux/matte-pulp
```

The archive is `target/matte-pulp-linux-<arch>.tar.gz`. See the [verification guide](tests/README.md) for test commands and texture regeneration.

### Windows

Requires Rust stable (`x86_64-pc-windows-gnu` or MSVC):

```powershell
./build-release.ps1
```

Run checks and tests:

```sh
cargo fmt -- --check
cargo clippy --all-targets -- -D warnings
cargo test --all-targets
```

### macOS (Apple Silicon)

Requires macOS 12+, Rust stable, and Xcode 16+ (Swift 6):

```sh
./build-macos.sh /tmp/mattepulp-build
./test-macos.sh /tmp/mattepulp-build
open /tmp/mattepulp-build/matte-pulp.app
```

For fixture-only checks without launching the app, use `./test-macos.sh /tmp/mattepulp-build --fixtures-only`. Both test modes check the built bundle's icon against the product source.

See [macos/README.md](macos/README.md) for full macOS build and testing details.

## Credits

- Inspired by [Paperman](https://paperman.cc).

## License

Source code and documentation are licensed under the [MIT License](LICENSE) (`Copyright (c) 2026 SueBwj`).
App icons, screenshots, and brand assets are excluded from the MIT grant; third-party dependencies retain their respective licenses.
