<div align="center">

<img src="assets/app-icon.png" width="96" alt="MattePulp 图标">

# MattePulp（柔纸）

**让屏幕的光，柔和一点。**

一款轻量、可穿透点击的 Windows / macOS 桌面纸纹覆盖工具，另有实验性 Linux 版本。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg)](#下载)
[![Release](https://img.shields.io/github/v/release/SueBwj/MattePulp?include_prereleases&filter=v*)](https://github.com/SueBwj/MattePulp/releases)

[English](README.md) · **简体中文**

[特性](#特性) · [下载](#下载) · [使用](#使用) · [源码构建](#源码构建) · [许可](#许可)

</div>

<br>

![阅读场景的原屏与经典哑光纸纹对比](showcase/reading-comparison.png)
<p align="center"><sub>右侧叠加经典哑光纸纹（原色，15% 强度）。</sub></p>

## 特性

- **无缝覆盖，自由穿透** — 通过分形噪声和纤维模拟生成的纸纹可无缝平铺于每块屏幕；鼠标与键盘操作直接穿透，不抢占焦点，也不出现在窗口切换列表中。
- **多种纹理与色调** — 内置 8 种纸张纹理与 3 种色调（原色、浅暖、暖纸），支持 15%–30% 强度调节。
- **智能控制** — 支持临时打盹、前景应用排除、登录时启动，以及基于本地时间或经纬度日出日落的**定时与日落**自动规则。
- **原生轻量，注重隐私** — 基于 Windows 原生（Rust / Win32）与 macOS 原生（AppKit）实现，macOS 端无需辅助功能或屏幕录制权限。
- **界面语言**：macOS 支持跟随系统、简体中文、繁體中文、English、日本語、한국어、Español、Français 和 Deutsch。Windows 支持简体中文和英语。
- **可选 Chrome 扩展** — 无需运行桌面端，即可通过工具栏面板为当前网页切换 8 种纸纹并调节 15%–30% 强度。详见 [Chrome 扩展说明](extension/README.md) 与 [隐私政策](PRIVACY.md)。

## 离线试纸间

用 Node.js 22+ 运行 `node studio/build.mjs`，双击 `target/MattePulp.html`。在样张内切换 8 款纸纹、3 种色调和 15% 至 30% 强度，可编辑样文、切换深色或拖动分界线对比。页面无需联网，只在浏览器中记住纸纹、色调与强度。

要沿用桌面端已有设置，请先导入该设备的 `settings.json` 再导出，保留定时与排除列表等其他字段。退出桌面端并备份旧文件，再将新文件放到对应设置目录，重新启动。导出的设置可能包含原文件的经纬度或排除列表，请妥善保管。Chrome 扩展在自己的面板里单独调节。

## 下载

**macOS · Apple Silicon**　[本机编译](macos/README.md#build-and-run)后直接打开输出目录中的 `Sue-Paper.app`。首次启动时可选择界面语言。[新版下载页](https://suebwj.github.io/MattePulp/download.html)自动跟随浏览器语言，通过[签名与公证](macos/README.md#distribution)后才启用下载。下方为旧版公开下载。

| 平台 | 版本 | 下载 |
|---|---|---|
| Windows (x64) | [v0.1.0](https://github.com/SueBwj/MattePulp/releases/tag/v0.1.0) | [matte-pulp-v0.1.0-windows-x64.zip](https://github.com/SueBwj/MattePulp/releases/download/v0.1.0/matte-pulp-v0.1.0-windows-x64.zip) |
| macOS (Apple Silicon) | [v0.1.1-macos.1](https://github.com/SueBwj/MattePulp/releases/tag/v0.1.1-macos.1) *（预发布）* | [matte-pulp-v0.1.1-macos.1-arm64.dmg](https://github.com/SueBwj/MattePulp/releases/download/v0.1.1-macos.1/matte-pulp-v0.1.1-macos.1-arm64.dmg) |

> **说明：** 已发布安装包可能落后于 `main` 分支（如需色调、定时与日落、macOS 强度滑杆等最新特性，请从源码构建）。macOS 预发布镜像为 ad-hoc 签名、未公证。

### Chrome 扩展

公开预览版 [matte-pulp-chrome-v0.1.5.zip](https://github.com/SueBwj/MattePulp/releases/download/chrome-extension-v0.1.5/matte-pulp-chrome-v0.1.5.zip)。支持八种语言的 0.1.6 是未发布的本地候选版，在仓库根目录运行 `python3 extension/package_upload.py WORKTREE` 可生成 `matte-pulp-chrome-v0.1.6.zip`。任选一包解压，在 `chrome://extensions` 开启开发者模式，点击「加载已解压的扩展程序」并选择含 `manifest.json` 的目录。[安装说明](extension/README.md)

## 使用

- **Windows：** 解压后运行程序（v0.1.0 为 `sue-paper.exe`，源码构建为 `matte-pulp.exe`），右键系统托盘图标即可调整纹理、色调、强度、打盹、应用排除与定时规则。配置文件位于 `%APPDATA%\Sue-Paper\settings.json`。
- **macOS：** 打开 `.dmg` 并启动 **MattePulp**，点击菜单栏图标，在「纸纹设置」中即时调节纹理、色调和强度。配置文件位于 `~/Library/Application Support/Sue-Paper/settings.json`，显示范围细节见 [macOS 说明](macos/README.md#display-behavior)。

- **Linux 源码版** 在配置窗口切换纸纹、强度或色调，改动立即生效。最小化窗口保留覆盖，关闭窗口退出。设置位于 `$XDG_CONFIG_HOME/MattePulp/settings.json`，默认在 `~/.config/MattePulp/`。打盹、应用排除、登录启动和定时目前仅在 Windows 与 macOS 上提供。
- **Windows 源码版** 菜单高亮时预览纸纹、强度或色调，确认后保存，按 Esc 取消。桌面版本的强度步长统一为 1%。

### 纹理一览

| 纹理 | 设置 ID | 观感 |
|---|---|---|
| **经典哑光** | `ClassicMatte` | 干净柔和，适合日常阅读 |
| **织物纹理** | `WhisperWeave` | 细密织纹，柔化刺眼亮色 |
| **羊皮纸** | `Parchment` | 偏暖色调，纸张颗粒更重 |
| **薄纱雾面** | `VellumMist` | 轻盈柔和的薄雾质感 |
| **云纤宣纸** | `RicePaper` | 浅色薄底，细短纤维 |
| **冷压棉纸** | `CottonRag` | 冷白色，细小起伏 |
| **竹帘纹纸** | `BambooLaid` | 横向帘纹和稀疏纵线 |
| **桑皮纸** | `Mulberry` | 暖褐色，交叠的长纤维 |

### 自动化

- **定时与日落：** 支持 24 小时制每日定时（`HH:mm`）与基于本地保存经纬度的日落至日出自动开启（采用 [NOAA 公开太阳方程](https://gml.noaa.gov/grad/solcalc/solareqns.PDF) 估算），可单独或组合启用。手动关闭、打盹与应用排除始终优先。
- **登录时启动：** 可在托盘或菜单栏直接开关。Windows 端建议先将可执行文件放在长期保留的目录后再启用。

## 源码构建

### Linux（实验性）

使用 Rust stable 编译资源，运行时需要 Python 3.9+、GTK 3、PyGObject 和 Pycairo。Ubuntu 可安装 `python3-gi python3-gi-cairo gir1.2-gtk-3.0 librsvg2-common shared-mime-info adwaita-icon-theme`。在启用合成的 X11 桌面运行。Wayland 还需合成器支持 layer-shell 并安装 `gir1.2-gtklayershell-0.1`。不支持透明覆盖时会禁用控件，仍可使用试纸间和 Chrome 扩展。

```sh
./build-linux.sh
./target/linux/matte-pulp
```

打包产物为 `target/matte-pulp-linux.tar.gz`。三平台测试、纸纹再生成及限制见[验证指南](tests/README.md)。

### Windows

需要 Rust stable（`x86_64-pc-windows-gnu` 或 MSVC）：

```powershell
./build-release.ps1
```

代码检查与测试：

```sh
cargo fmt -- --check
cargo clippy --all-targets -- -D warnings
cargo test --all-targets
```

### macOS（Apple Silicon）

需要 macOS 12+、Rust stable 及 Xcode 16+（Swift 6）：

```sh
./build-macos.sh /tmp/mattepulp-build
./test-macos.sh /tmp/mattepulp-build
open /tmp/mattepulp-build/Sue-Paper.app
```

如需只运行夹具检查而不启动应用，可使用 `./test-macos.sh /tmp/mattepulp-build --fixtures-only`。两种测试模式都会将构建出的应用图标与产品源图比较。

更多细节见 [macos/README.md](macos/README.md)。

## 致谢

- 数字哑光表面的灵感来自 [Paperman](https://paperman.cc)。

## 许可

本仓库的源代码与文档采用 [MIT 许可](LICENSE)（`Copyright (c) 2026 SueBwj`）。
应用图标、截图与品牌素材不包含在 MIT 授权范围内，第三方依赖遵循其各自原有许可。
