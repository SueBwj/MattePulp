<div align="center">

<img src="assets/app-icon.png" width="96" alt="MattePulp Icon">

# MattePulp

**Make your screen read like matte paper.**

A lightweight, click-through paper-texture overlay for Windows and macOS.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS-lightgrey.svg)](#download)
[![Release](https://img.shields.io/github/v/release/SueBwj/MattePulp?include_prereleases&filter=v*)](https://github.com/SueBwj/MattePulp/releases)

**English** · [简体中文](README.zh-CN.md)

[Features](#features) · [Download](#download) · [Usage](#usage) · [Build](#building-from-source) · [License](#license)

</div>

<br>

![Before and after Classic Matte overlay on a reading scene](showcase/reading-comparison.png)
<p align="center"><sub>Classic Matte texture applied to the right half (Original tone, 15% intensity).</sub></p>

## Features

- **Seamless & Click-Through** — Procedurally generated fractal-noise textures tile cleanly across every display. Mouse and keyboard input pass straight through without stealing focus or appearing in window switchers.
- **Textures & Tones** — Combine 4 paper textures with 3 color tones (*Original*, *Light Warm*, *Warm Paper*) and adjustable intensity (15%–30%).
- **Smart Automation** — Supports quick snooze, per-app exclusion, launch at login, and automatic **Schedule & Sunset** rules (24-hour local schedule or solar sunset-to-sunrise based on coordinates).
- **Privacy-First & Native** — Built with native Windows (Rust / Win32) and macOS (AppKit) APIs. No Accessibility or Screen Recording permissions required on macOS.
- **Bilingual UI** — Follows your system language by default, with manual switching between English and Simplified Chinese.
- **Optional Chrome Extension** — Switch between 4 paper textures and adjust intensity (15%–30%) on the current page from the toolbar panel without running the desktop app. See the [extension guide](extension/README.md) and [privacy policy](PRIVACY.md).

## Download

| Platform | Release | Package |
|---|---|---|
| Windows (x64) | [v0.1.0](https://github.com/SueBwj/MattePulp/releases/tag/v0.1.0) | [sue-paper-v0.1.0-windows-x64.zip](https://github.com/SueBwj/MattePulp/releases/download/v0.1.0/sue-paper-v0.1.0-windows-x64.zip) |
| macOS (Apple Silicon) | [v0.1.1-macos.1](https://github.com/SueBwj/MattePulp/releases/tag/v0.1.1-macos.1) *(prerelease)* | [Sue-Paper-macOS-arm64-local-d9fb2c7.dmg](https://github.com/SueBwj/MattePulp/releases/download/v0.1.1-macos.1/Sue-Paper-macOS-arm64-local-d9fb2c7.dmg) |

> **Note:** Prebuilt packages may lag behind `main` (build from source for the latest features such as tones, scheduling, and the macOS intensity slider). macOS builds are ad-hoc signed and not notarized.

### Chrome extension

On the [Releases page](https://github.com/SueBwj/MattePulp/releases), find `chrome-extension-v0.1.4` and select `MattePulp-Chrome-v0.1.4.zip` under Assets, not `Source code (zip)`. If that asset is not listed yet, it is not available to download from this page. Extract the ZIP before loading it in Chrome; see the [installation guide](extension/README.md).

## Usage

- **Windows:** Extract the archive and run `sue-paper.exe`. Right-click the system tray icon to configure textures, tones, intensity, snooze, app exclusions, and scheduling. Settings are stored in `%APPDATA%\Sue-Paper\settings.json`.
- **macOS:** Open the `.dmg` and launch **MattePulp**. Click the menu bar icon to adjust settings (including a 15%–30% live intensity slider in source builds). Settings are stored in `~/Library/Application Support/Sue-Paper/settings.json`. See [macOS notes](macos/README.md#display-behavior) for display behavior details.

### Textures

| Texture | ID | Look & Feel |
|---|---|---|
| **Classic Matte** | `ClassicMatte` | Clean, soft grain for everyday reading |
| **Whisper Weave** | `WhisperWeave` | Fine woven texture that softens bright UIs |
| **Sunbaked Parchment** | `Parchment` | Warm tone with heavier paper grain |
| **Vellum Mist** | `VellumMist` | Subtle, lightweight matte haze |

### Automation

- **Schedule & Sunset:** Enable a daily `HH:mm` window, local sunset-to-sunrise coverage (estimated via [NOAA solar equations](https://gml.noaa.gov/grad/solcalc/solareqns.PDF) using locally stored coordinates), or both. Manual disable, snooze, and app exclusions always take priority.
- **Launch at Login:** Toggle directly from the tray or menu bar. On Windows, place `sue-paper.exe` in a permanent directory before enabling.

## Building from Source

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
