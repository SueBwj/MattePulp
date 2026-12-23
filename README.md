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

- **Eight papers, three tones.** Pair the fine grain of Classic Matte or the long fibers of Mulberry with Original, Light Warm or Warm Paper. Current desktop source builds support 15% to 30% opacity. [Compare the textures](#textures).
- **Click straight through.** The paper tiles seamlessly across displays, stays out of the window switcher and leaves keyboard focus in your app. Select text and switch windows as usual.
- **Start at sunset, pause for photos.** On Windows and macOS, launch at login and use a local schedule or sunset-to-sunrise rules. Exclude a photo editor to hide the paper while that window is active, or snooze it manually.
- **Native, bilingual controls.** Windows uses Rust and Win32. The macOS app uses AppKit and needs no Accessibility or Screen Recording permissions. Follow the system language or switch between English and Simplified Chinese.

## Download

| Platform | Release | Package |
|---|---|---|
| Windows (x64) | [v0.1.0](https://github.com/SueBwj/MattePulp/releases/tag/v0.1.0) | [Download ZIP](https://github.com/SueBwj/MattePulp/releases/download/v0.1.0/sue-paper-v0.1.0-windows-x64.zip) |
| macOS (Apple Silicon) | [v0.1.1-macos.1](https://github.com/SueBwj/MattePulp/releases/tag/v0.1.1-macos.1) *(prerelease)* | [Download DMG](https://github.com/SueBwj/MattePulp/releases/download/v0.1.1-macos.1/Sue-Paper-macOS-arm64-local-d9fb2c7.dmg) |

> **Note:** Prebuilt packages may lag behind `main` (build from source for the latest features such as tones, scheduling, and the macOS intensity slider). macOS builds are ad-hoc signed and not notarized.

- **Linux (experimental)** requires a composited desktop. Follow the [source build instructions](#building-from-source).

### Chrome extension

The source build offers eight textures and 15% to 30% intensity on the current page. Version 0.1.3 and the 0.1.4 candidate only toggle Classic Matte. See the [privacy policy](PRIVACY.md).

On the [Releases page](https://github.com/SueBwj/MattePulp/releases), find `chrome-extension-v0.1.4` and select `MattePulp-Chrome-v0.1.4.zip` under Assets, not `Source code (zip)`. If that asset is not listed yet, it is not available to download from this page. Extract the ZIP before loading it in Chrome; see the [installation guide](extension/README.md).

## Offline paper studio

Run `python3 -m http.server 8000 --bind 127.0.0.1` at the repository root and open the [local home page](http://127.0.0.1:8000/). Drag the divider or use the arrow keys to compare the original with the paper. The preview scale runs from 0% to 100%, with 100% corresponding to 30% opacity.

Run `node studio/build.mjs` with Node.js 22+ and open `target/MattePulp.html`. The Chinese-language preview works offline. Edit the sample text, compare the original and paper views with the divider, try dark backgrounds, and adjust all eight textures, three tones and 16 intensity levels. Only the paper selection is remembered by the browser.

To preserve other settings, import this device’s existing `settings.json` before exporting. Quit the desktop app, back up the previous file, replace it and relaunch. Keep the export private if it includes coordinates or exclusions. The Chrome extension has its own controls.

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
