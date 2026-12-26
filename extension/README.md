# MattePulp 网页纸层（Chrome）

这是独立于桌面程序的 Chrome 扩展。点击工具栏图标打开面板，可在当前网页选择八种纸纹，并在 0%–100% 范围内实时调节纸纹强度，无需配置站点规则或运行桌面程序。

公开预览版 0.1.5 提供四种纸纹和强度调节，源码候选版 0.1.6 提供八种纸纹和原色、浅暖、暖纸三种色调。

从 0.1.6 起，扩展自动跟随 Chrome 界面语言，支持简体中文、繁體中文、English、日本語、한국어、Español、Français 和 Deutsch。Chrome 跟随系统时，扩展也跟随系统。其他语言回退至英语。

本地源码版开启当前标签页的纸层后，可选择原版、明暗适配、细腻低噪、粗颗粒或自然长纤。展开“高级调节”可选择底色、调整六项参数或恢复原版。点击“保存”仅更新当前纸张的质感。取消、Esc 或关闭面板可放弃预览。旧记录默认使用原版，已保存的自定义值可重新选择。

## Installation and use

The public 0.1.5 preview includes four papers and an intensity slider. The 0.1.6 source candidate includes eight papers with Original, Light warm and Warm paper tones. Starting with 0.1.6, the extension follows Chrome’s interface language, including when Chrome follows the operating system. Unsupported languages fall back to English. On Windows, Linux or macOS desktop Chrome, developer mode must be available. No desktop app or build tools are required.

1. Download the public preview [matte-pulp-chrome-v0.1.5.zip](https://github.com/SueBwj/MattePulp/releases/download/chrome-extension-v0.1.5/matte-pulp-chrome-v0.1.5.zip). For the unpublished multilingual 0.1.6 candidate, run `python3 extension/package_upload.py WORKTREE` from the repository root to create `matte-pulp-chrome-v0.1.6.zip`.
2. Extract the ZIP to a folder you will keep. Chrome cannot load the ZIP directly; keep the extracted folder in place.
3. Open `chrome://extensions`, turn on Developer mode, select **Load unpacked**, and choose the folder directly containing `manifest.json`. If Chrome cannot find the manifest, check which folder you selected.
4. Open a regular webpage. If needed, pin MattePulp from the toolbar's extensions menu. In the source build, click its icon to open the control panel without modifying the page; pick one of the eight papers, drag the 0%–100% intensity slider, or click **Enable paper overlay** / **Disable paper overlay**. Your chosen texture, tone and intensity are remembered locally on this device for other tabs. Each tab still turns on only when you activate it; the layer stays on through same-document navigation and returns after a reload or navigation while Chrome still grants access. Closing the overlay or restarting Chrome ends the session. A failed storage read skips the current restore. If access is denied, the extension tries to clear the session or block it locally. If every write fails and the background worker restarts, renewed access may allow the old session to restore.
5. An exclamation mark on the icon (or an unavailable notice inside the panel) means the layer cannot be shown on that page.

In this source build, enable the overlay on the current tab to preview a finish. Expand Advanced to adjust six sliders, choose a background or restore the original finish. Save changes only the current paper’s finish. Cancel, Escape or closing the popup discards the preview. Each paper retains its last saved custom values locally.

The extension does not update automatically: download, extract, and manually load each new version. If you installed an older source version, remove it and completely restart Chrome before installing the new one. The extension ID and old settings may not be retained. If a managed browser disables developer mode, contact its administrator rather than bypassing the restriction.

## 安装和使用

适用于能够开启开发者模式的 Windows、Linux 或 macOS 桌面 Chrome，无需安装桌面程序或构建工具。

1. 下载公开预览版 [matte-pulp-chrome-v0.1.5.zip](https://github.com/SueBwj/MattePulp/releases/download/chrome-extension-v0.1.5/matte-pulp-chrome-v0.1.5.zip)。如需未发布的多语言候选版 0.1.6，在仓库根目录运行 `python3 extension/package_upload.py WORKTREE` 生成 `matte-pulp-chrome-v0.1.6.zip`。
2. 将 ZIP 解压到长期保留的目录。Chrome 不能直接加载 ZIP；请保留解压后的文件夹。
3. 在 Chrome 地址栏打开 `chrome://extensions`，开启“开发者模式”，点击“加载已解压的扩展程序”，选择直接包含 `manifest.json` 的文件夹。如果提示找不到清单，请检查是否选中了该文件夹。
4. 打开普通网页，必要时通过工具栏的扩展程序菜单固定 MattePulp 图标。源码构建版点击图标仅打开控制面板，不改写当前网页；可在面板中直选经典哑光、织物纹理、羊皮纸、薄纱雾面、云纤宣纸、冷压棉纸、竹帘纹纸或桑皮纸，拖动 0%–100% 强度滑杆，或点击“开启纸层”/“关闭纸层”。已选纸纹、色调与强度会仅在本机记住以便新标签页沿用，但每个标签页仍需手动开启；同文档翻页保留纸层，刷新或导航后仅在 Chrome 仍允许访问时恢复。手动关闭成功或浏览器重启后不会自动恢复。读取会话或禁止恢复标记失败时跳过本次恢复，保留原记录。
5. 图标出现感叹号或面板提示不可用时，表示无法在当前页面显示纸层。

扩展不会自动更新：更新时需重新下载、解压并手动加载新版。旧源码安装用户应先卸载旧版并完全重启 Chrome，再按上述步骤安装；不承诺保留扩展 ID 或旧设置。受管理的浏览器如果禁用了开发者模式，请联系管理员，不要尝试绕过。

扩展仅请求 `activeTab`、`scripting` 和 `storage`，只在手动开启的标签页及 Chrome 仍允许访问的后续文档中注入；`chrome.storage.local` 在本机保存所选纸纹、色调、强度与每款纸的质感设置，`chrome.storage.session` 临时保存已开启标签页的状态以便恢复。自动注入失败且旧会话记录无法清除时，扩展会尝试在 `chrome.storage.local` 中按标签页标识保存禁止恢复标记。若写入失败，再尝试在扩展专用的 IndexedDB 中保存同样的标记。手动重新开启或关闭标签页时会尝试移除标记。如果所有写入都失败，后台进程重启且 Chrome 再次允许访问后，旧会话可能自动恢复。数据不跨设备同步，不读取网址或网页内容，不保存站点规则或联网传输数据。网页可以检测到覆盖元素。旧版数据不会由新版访问、迁移或自动擦除。此安装方式不承诺原地升级。

Chrome 内部页面、Chrome 网上应用店、本地文件、无痕模式和手机浏览器不在兼容承诺内。网站可能阻止或覆盖纸层，网页全屏或原生模态框可能位于其上方；不同站点和登录后的微信读书体验不保证兼容。

## 从源码构建 ZIP

当前源码把包内 30% 基准纸纹绘制到 Canvas 并按目标强度（0%–100%）缩放透明度，不加载图片网址。普通网页限制图片来源时，只要 Chrome 允许扩展运行，点击面板控件即可绘制纸纹；网页的图片策略仍然生效。

在仓库根目录用 Python 3 和 Git 从指定提交构建：

```sh
python3 extension/package_upload.py "$(git rev-parse HEAD)"
```

默认输出 `matte-pulp-chrome-v<版本>.zip`。命令只支持采用工具栏面板清单及当前白名单依赖的提交；旧版提交会被拒绝。命令只读取该提交中的白名单运行文件与仓库根目录的 MIT `LICENSE`，不读取未提交的改动。同一提交重复构建得到相同字节。记录扩展版本、提交 ID 和 SHA-256，并在隔离 Chrome 中从这个 ZIP 的解包目录复验。分发时使用通过复验的同一个 ZIP，而不是源码压缩包。

`icon-128.png` 沿用项目的 `assets/app-icon.png`，图案缩放为 96×96，在 128×128 的透明画布上居中。

## 测试

使用 Node.js 22+、Python 3 和 Git 运行 `npm --prefix extension test`。Linux 解码图标需 Pillow。测试分别打包当前提交和工作区。只在本地体验时可运行 `python3 extension/package_upload.py WORKTREE target/matte-pulp-chrome-preview.zip`（先创建 target 目录），解压后加载；正式发布仍须使用提交 ID 构建。

缺少色调的旧设置沿用原色。0% 完全透明，旧版 15%、20%、25%、30% 分别显示为 50%、67%、83%、100%。仅切换纸纹或色调时，保留原始强度。纸纹随网页主文档横向或纵向滚动，滚回同一位置时纹理保持一致。页内独立滚动的区域不会带动整页纸纹。画布随显示密度和网页缩放更新，每个标签页最多使用约 1600 万个画布像素。生成源文件和隔离浏览器的端到端测试见[验证指南](../tests/README.md)。
