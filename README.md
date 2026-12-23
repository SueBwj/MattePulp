<div align="center">

<img src="assets/app-icon.png" width="96" alt="MattePulp Icon">

# MattePulp

**Make your screen read like matte paper.**

A lightweight, click-through paper-texture overlay for Windows and macOS, with experimental Linux support.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)](#download)
[![Release](https://img.shields.io/github/v/release/SueBwj/MattePulp?include_prereleases&filter=v*)](https://github.com/SueBwj/MattePulp/releases)

**English** · [简体中文](README.zh-CN.md)

[Features](#features) · [Download](#download) · [Usage](#usage) · [Build](#building-from-source) · [License](#license)

</div>

<br>

![Before and after Classic Matte overlay on a reading scene](showcase/reading-comparison.png)
<p align="center"><sub>Classic Matte texture applied to the right half (Original tone, 15% intensity).</sub></p>

## Features

- **Seamless & Click-Through** — Procedurally generated textures tile cleanly across every display. Mouse and keyboard input pass straight through without stealing focus or appearing in window switchers.
- **Textures & Tones** — Combine 8 paper textures with 3 color tones (*Original*, *Light Warm*, *Warm Paper*) and adjustable intensity (15%–30%).
- **Smart Automation** — Supports quick snooze, per-app exclusion, launch at login, and automatic **Schedule & Sunset** rules (24-hour local schedule or solar sunset-to-sunrise based on coordinates).
- **Privacy-First & Native** — Built with native Windows (Rust / Win32) and macOS (AppKit) APIs. No Accessibility or Screen Recording permissions required on macOS.
- **Interface language**: macOS follows the system or lets you choose Simplified Chinese, Traditional Chinese, English, Japanese, Korean, Spanish, French or German. Windows supports English and Simplified Chinese.
- **Optional Chrome Extension** — Switch between 8 paper textures and adjust intensity (15%–30%) on the current page from the toolbar panel without running the desktop app. See the [extension guide](extension/README.md) and [privacy policy](PRIVACY.md).

## Offline paper studio

Run `node studio/build.mjs` with Node.js 22+ and open `target/MattePulp.html`. The Chinese-language preview works offline. Edit the sample text, compare the original and paper views with the divider, try dark backgrounds, and adjust all eight textures, three tones and 16 intensity levels. Only the paper selection is remembered by the browser.

To preserve other settings, import this device’s existing `settings.json` before exporting. Quit the desktop app, back up the previous file, replace it and relaunch. Keep the export private if it includes coordinates or exclusions. The Chrome extension has its own controls.

## Download

**macOS · Apple Silicon**　[Build locally](#macos-apple-silicon) and launch the app from the build directory. Choose the app language on first launch. The [new download page](https://suebwj.github.io/MattePulp/download.html) follows the browser language and enables downloads only after [signing and notarization](macos/README.md#distribution). The link below is an older public release.

| Platform | Release | Package |
|---|---|---|
| Windows (x64) | [v0.1.0](https://github.com/SueBwj/MattePulp/releases/tag/v0.1.0) | [matte-pulp-v0.1.0-windows-x64.zip](https://github.com/SueBwj/MattePulp/releases/download/v0.1.0/matte-pulp-v0.1.0-windows-x64.zip) |
| macOS (Apple Silicon) | [v0.1.1-macos.1](https://github.com/SueBwj/MattePulp/releases/tag/v0.1.1-macos.1) *(prerelease)* | [matte-pulp-v0.1.1-macos.1-arm64.dmg](https://github.com/SueBwj/MattePulp/releases/download/v0.1.1-macos.1/matte-pulp-v0.1.1-macos.1-arm64.dmg) |

> **Note:** Prebuilt packages may lag behind `main` (build from source for the latest features such as tones, scheduling, and the macOS intensity slider). The macOS prerelease linked above is ad-hoc signed and not notarized.

### Chrome extension

Public preview: [matte-pulp-chrome-v0.1.5.zip](https://github.com/SueBwj/MattePulp/releases/download/chrome-extension-v0.1.5/matte-pulp-chrome-v0.1.5.zip). The eight-language 0.1.6 candidate is local only. Run `python3 extension/package_upload.py WORKTREE` at the repository root to create `matte-pulp-chrome-v0.1.6.zip`. Extract either ZIP, enable Developer mode at `chrome://extensions`, choose **Load unpacked** and select the folder containing `manifest.json`. See the [installation guide](extension/README.md).

## Usage

- **Windows:** Extract the archive and run the executable (`sue-paper.exe` in v0.1.0, `matte-pulp.exe` in source builds). Right-click the system tray icon to configure textures, tones, intensity, snooze, app exclusions, and scheduling. Settings are stored in `%APPDATA%\Sue-Paper\settings.json`.
- **macOS:** Open the `.dmg` and launch **MattePulp**. Click the menu bar icon to adjust settings (including a Paper Settings panel for texture, tone and a live 15% to 30% slider in source builds). Settings are stored in `~/Library/Application Support/Sue-Paper/settings.json`. See [macOS notes](macos/README.md#display-behavior) for display behavior details.

- **Linux source build** uses a live settings window. Minimize it to keep the overlay and close it to quit. Settings live in `$XDG_CONFIG_HOME/MattePulp/settings.json`, defaulting to `~/.config/MattePulp/`. Scheduling, snooze, exclusions and login registration are available on Windows and macOS only.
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

Build the resources with Rust stable. Run with Python 3.9+, GTK 3, PyGObject and Pycairo on composited X11. On Ubuntu install `python3-gi python3-gi-cairo gir1.2-gtk-3.0 librsvg2-common shared-mime-info adwaita-icon-theme`. Wayland requires a layer-shell compositor and `gir1.2-gtklayershell-0.1`. Unsupported desktops disable overlay controls. The offline studio and Chrome extension remain usable.

```sh
./build-linux.sh
./target/linux/matte-pulp
```

The archive is `target/matte-pulp-linux.tar.gz`. See the [verification guide](tests/README.md) for test commands and texture regeneration.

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
open /tmp/mattepulp-build/Sue-Paper.app
```

For fixture-only checks without launching the app, use `./test-macos.sh /tmp/mattepulp-build --fixtures-only`. Both test modes check the built bundle's icon against the product source.

See [macos/README.md](macos/README.md) for full macOS build and testing details.

## Credits

- Inspired by [Paperman](https://paperman.cc).

## License

Source code and documentation are licensed under the [MIT License](LICENSE) (`Copyright (c) 2026 SueBwj`).
App icons, screenshots, and brand assets are excluded from the MIT grant; third-party dependencies retain their respective licenses.
