<picture>
  <source media="(prefers-color-scheme: dark)" srcset="showcase/home-zh-dark.png">
  <img width="100%" src="showcase/home-zh-light.png" alt="MattePulp 柔纸 · 让屏幕的光，柔和一点。《山色入纸》左侧为原屏，右侧铺上经典哑光纸纹。">
</picture>

<p align="center">左侧为原屏 · 右侧为经典哑光纸纹</p>

<div align="center">

**[查看发布包](https://github.com/SueBwj/MattePulp/releases)** · [选择平台](#下载) · [离线试纸间](#离线试纸间) · [使用](#使用) · [源码构建](#源码构建) · [许可](#许可) · [English](README.md)

</div>

# MattePulp 柔纸

为 Windows 和 macOS 的每块屏幕铺一层纸纹。读长文、写笔记时，鼠标和键盘依然直接操作原来的窗口。只想给网页加纸纹，可以单独安装 [Chrome 扩展](#chrome-扩展)。Linux 版仍在实验中。

## 特性

- **八种纸纹，三种色调**。从细密的经典哑光到长纤维的桑皮纸，搭配原色、浅暖或暖纸。当前桌面源码支持 0% 至 100% 的强度，最高对应 30% 不透明度。[看看每种纸的特点](#纹理一览)。
- **点击直接穿透**。纸层无缝平铺，不抢焦点，也不出现在窗口切换列表里。选中文字、滚动页面、切换应用都和原来一样。
- **日落开启，修图时暂停**。在 Windows 和 macOS 上，可以设为登录时启动，按本地时间或日出日落自动开关。把修图软件加入排除列表，切到前台时纸层会暂时隐藏。也可以手动打盹。
- **原生界面**。Windows 使用 Rust 和 Win32，支持简体中文和英语。macOS 使用 AppKit，无需辅助功能或屏幕录制权限，首次启动可选择跟随系统、简体中文、繁體中文、English、日本語、한국어、Español、Français 或 Deutsch。

## 下载

**macOS · Apple Silicon**　[本机编译](macos/README.md#build-and-run)后直接打开输出目录中的 `matte-pulp.app`。首次启动时可选择界面语言。[新版下载页](https://suebwj.github.io/MattePulp/download.html)自动跟随浏览器语言，通过[签名与公证](macos/README.md#distribution)后才启用下载。下方为旧版公开下载。

| 平台 | 版本 | 下载 |
|---|---|---|
| Windows (x64) | [v0.1.0](https://github.com/SueBwj/MattePulp/releases/tag/v0.1.0) | [下载 ZIP](https://github.com/SueBwj/MattePulp/releases/download/v0.1.0/matte-pulp-v0.1.0-windows-x64.zip) |
| macOS (Apple Silicon) | [v0.1.1-macos.1](https://github.com/SueBwj/MattePulp/releases/tag/v0.1.1-macos.1) *（预发布）* | [下载 DMG](https://github.com/SueBwj/MattePulp/releases/download/v0.1.1-macos.1/matte-pulp-v0.1.1-macos.1-arm64.dmg) |

> **说明：** 已发布安装包可能落后于 `main` 分支（如需色调、定时与日落、macOS 强度滑杆等最新特性，请从源码构建）。macOS 预发布镜像为 ad-hoc 签名、未公证。

- **Linux（实验性）** 需要支持透明合成的桌面，请按[源码构建说明](#源码构建)安装。

### Chrome 扩展

公开预览版 [matte-pulp-chrome-v0.1.5.zip](https://github.com/SueBwj/MattePulp/releases/download/chrome-extension-v0.1.5/matte-pulp-chrome-v0.1.5.zip)。支持八种语言的 0.1.6 是未发布的本地候选版，在仓库根目录运行 `python3 extension/package_upload.py WORKTREE` 可生成 `matte-pulp-chrome-v0.1.6.zip`。任选一包解压，在 `chrome://extensions` 开启开发者模式，点击「加载已解压的扩展程序」并选择含 `manifest.json` 的目录。[安装说明](extension/README.md) 参阅[隐私政策](PRIVACY.md)。

## 离线试纸间

在仓库根目录运行 `python3 -m http.server 8000 --bind 127.0.0.1`，打开 [本地首页](http://127.0.0.1:8000/)。拖动《山色入纸》上的分界线或用方向键比较原屏与纸纹。首页的 0% 至 100% 是预览刻度，最高对应 30% 不透明度。

用 Node.js 22+ 运行 `node studio/build.mjs`，双击 `target/MattePulp.html` 即可离线使用。可编辑样文、切换深色背景或拖动分界线对比。试纸间提供 8 款纸纹和 3 种色调，强度从 0% 到 100%，每次调节 1 个百分点。强度为 50% 时，导出的 `intensity` 为 `15`，100% 时为 `30`。

浏览器允许本地存储时，试纸间会记住所选纸张、色调、强度和每张纸已保存的质感。刷新后，未保存的质感预览和样文修改会丢失。Chrome 扩展单独保存偏好。

要沿用桌面端已有设置，请先导入该设备的 `settings.json`，再导出完整配置，以保留定时、排除列表等字段。刷新后需重新导入原文件。退出桌面端并备份旧文件，再将新文件放到对应设置目录，重新启动。导出的设置可能包含原文件的经纬度或排除列表，请妥善保管。

## 使用

- **Windows：** 解压后运行程序（v0.1.0 为 `sue-paper.exe`，源码构建为 `matte-pulp.exe`），右键系统托盘图标即可调整纹理、色调、强度、打盹、应用排除与定时规则。配置文件位于 `%APPDATA%\Sue-Paper\settings.json`。
- **macOS：** 打开 `.dmg` 并启动 **MattePulp**，点击菜单栏图标，在「纸纹设置」中即时调节纹理、色调和强度。配置文件位于 `~/Library/Application Support/Sue-Paper/settings.json`，显示范围细节见 [macOS 说明](macos/README.md#display-behavior)。

- **Linux 源码版** 会立即保存纸张、色调和强度。旧配置的 `intensity` 值 `20` 显示为 67%，不调节滑杆就保留原值 `20`。
  - 可按纸张预览质感。点击「保存质感」会保存所有纸张的草稿，点击「取消」或按 Esc 会丢弃全部草稿。已保存的纸张、色调和强度不受影响。
  - 可暂停 5 或 15 分钟，也可提前恢复。手动关闭纸纹后，倒计时结束也不会自动开启。最小化窗口可保持运行，关闭窗口则退出并结束计时。
  - 设置位于 `$XDG_CONFIG_HOME/MattePulp/settings.json`，默认在 `~/.config/MattePulp/`。遇到未知纸纹时，应用暂用默认纸张，在首次保存前将原文件备份为 `.bak`。应用排除、登录启动和定时目前仅在 Windows 与 macOS 上提供。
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

在目标架构的 Linux 上用 Rust stable 编译动态库和资源，运行时需要 Python 3.9+、GTK 3、PyGObject 和 Pycairo。Ubuntu 可安装 `python3-gi python3-gi-cairo gir1.2-gtk-3.0 librsvg2-common shared-mime-info adwaita-icon-theme`。在启用合成的 X11 桌面运行。Wayland 还需合成器支持 layer-shell 并安装 `gir1.2-gtklayershell-0.1`。不支持透明覆盖时会禁用控件，仍可使用试纸间和 Chrome 扩展。

安全保存要求内核和配置目录所在的文件系统支持 `renameat2` 的独占创建和原子交换。若 libc 未提供此函数（如使用 musl 的 Alpine），构建脚本会使用 C 编译器和目标系统头文件编译兼容库。请在目标系统上构建。若无法执行这些操作，应用会提示原因并保留原配置。

更新已有设置还需要 Linux 读租约（`F_SETLEASE`）。请关闭以可写方式打开设置文件的编辑器后重试。若文件已更改，请重新打开应用。保存或回滚时若留下 `settings.json.*.conflict`，面板在重试和重启后仍会显示路径。请与 `settings.json` 对比，恢复后将文件移到别处。保存期间请勿操作恢复文件。应用会检查被换出的文件是否仍有写入者，但无法阻止其他进程替换或删除目录项。

```sh
./build-linux.sh
./target/linux/matte-pulp
```

打包产物为 `target/matte-pulp-linux-<arch>.tar.gz`。三平台测试、纸纹再生成及限制见[验证指南](tests/README.md)。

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
open /tmp/mattepulp-build/matte-pulp.app
```

如需只运行夹具检查而不启动应用，可使用 `./test-macos.sh /tmp/mattepulp-build --fixtures-only`。两种测试模式都会将构建出的应用图标与产品源图比较。

更多细节见 [macos/README.md](macos/README.md)。

## 致谢

- 数字哑光表面的灵感来自 [Paperman](https://paperman.cc)。

## 许可

本仓库的源代码与文档采用 [MIT 许可](LICENSE)（`Copyright (c) 2026 SueBwj`）。
应用图标、截图与品牌素材不包含在 MIT 授权范围内，第三方依赖遵循其各自原有许可。
