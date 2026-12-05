# MattePulp 网页纸层（Chrome）

这是独立于桌面程序的 Chrome 扩展。点击工具栏图标，即可在当前网页显示或关闭经典哑光纸纹，无需配置规则或运行桌面程序。

## 使用

1. 在桌面 Chrome 的扩展程序页面开启开发者模式，选择“加载已解压的扩展程序”，选择本目录。
2. 打开网页，点击工具栏中的扩展图标显示纸层，再点一次关闭。其他标签页需分别点击。刷新、导航或重启后纸层不会自动恢复。
3. 图标出现感叹号表示无法在当前页面显示纸层，可将指针移到图标上查看提示。

扩展仅请求 `activeTab` 和 `scripting`，只在点击后操作当前标签页，不读取网址或网页内容，不保存规则或联网传输数据。网页可以检测到覆盖元素。旧版数据不会由新版访问、迁移或自动擦除。旧源码安装用户应先卸载旧版并完全重启 Chrome，再安装新版；此方法不代表支持商店原地升级。

Chrome 内部页面、Chrome 网上应用店、本地文件、无痕模式和手机浏览器不在兼容承诺内。网站可能阻止或覆盖纸层，网页全屏或原生模态框可能位于其上方；不同站点和登录后的微信读书体验不保证兼容。

## 构建商店 ZIP

在仓库根目录用 Python 3 和 Git 从指定提交构建：

```sh
python3 extension/package_upload.py "$(git rev-parse HEAD)" MattePulp-Chrome.zip
unzip -t MattePulp-Chrome.zip
```

命令只支持采用点击触发清单及当前白名单依赖的提交；旧规则版提交会被拒绝。命令只读取该提交中的白名单运行文件与仓库根目录的 MIT `LICENSE`，不读取未提交的改动。同一提交重复构建得到相同字节。记录扩展版本、提交 ID 和 SHA-256，并在隔离 Chrome 中从这个 ZIP 的解包目录复验。送审时使用通过复验的同一个 ZIP，而不是源码压缩包。

`icon-128.png` 沿用项目的 `assets/app-icon.png`，图案缩放为 96×96，在 128×128 的透明画布上居中。

## 测试

使用 Node.js 运行 `npm --prefix extension test`。还需要在隔离 Chrome 中验证实际页面、站内导航、权限和阅读交互。纸纹来自项目的共享纹理生成器，使用经典哑光、原色、15% 强度。

重新生成纸纹：运行 `cargo run --locked --release --bin export_textures -- <临时输出目录>`，然后运行 `python3 extension/export_texture.py <临时输出目录>/ClassicMatte-15.bgra extension/texture.js`。
