# MattePulp 网页纸层（Chrome）

这是独立于桌面程序的 Chrome 扩展。它只在用户点击时，为已选 HTTPS 网页的当前标签页显示纸层；不需要运行桌面程序，也不保留站点访问授权。

## 使用

1. 在桌面 Chrome 的扩展程序页面开启开发者模式，选择“加载已解压的扩展程序”，选择本目录。
2. 右键工具栏中的扩展图标并选择“选项”，输入完整 HTTPS 网址并添加。默认仅匹配同来源、同路径的一个网页；选择目录时，网址必须以 `/` 结尾，才会覆盖该目录及其下的路径。
3. 打开已选网页，点击扩展图标。其他标签页需要分别点击。图标出现感叹号表示当前页面未匹配规则或无法显示纸层。再次点击可关闭；刷新、跳转、暂停或删除规则后，需要重新点击。

网址清单仅保存在当前 Chrome 的本机扩展存储中，不同步或上传。扩展只请求 `activeTab`、`scripting` 和本机 `storage` 权限。点击扩展时 Chrome 可能临时授权当前标签页，即使它不符合规则；扩展不会为不匹配的网址绘制纸层。查询参数、锚点、网址中的账号或密码不受支持，扩展不会静默扩大范围。网页可以检测到注入的元素。

首版不支持 Chrome 内部页面、Chrome 网上应用店、本地文件、无痕模式或手机浏览器。网站可能阻止或覆盖纸层，网页全屏或原生模态框可能位于其上方；不同站点和登录后的微信读书体验不保证兼容。

## 构建商店 ZIP

在仓库根目录用 Python 3 和 Git 从指定提交构建。以下以当前提交为例；复验时请传入已锁定的完整提交 ID：

```sh
python3 extension/package_upload.py "$(git rev-parse HEAD)" MattePulp-Chrome.zip
unzip -t MattePulp-Chrome.zip
```

命令只读取该提交中的运行文件与仓库根目录的 MIT `LICENSE`，不读取未提交的改动。输出 ZIP 的根目录包含 `manifest.json`；同一提交重复构建得到相同字节。记录命令输出的扩展版本、提交 ID 和 SHA-256，并在隔离 Chrome 中从这个 ZIP 的解包目录复验。送审时使用通过复验的同一个 ZIP，而不是 GitHub 的源码压缩包。新增扩展运行文件时，也要将其加入 `package_upload.py` 的打包清单。

`icon-128.png` 沿用项目的 `assets/app-icon.png`，图案缩放为 96×96，在 128×128 的透明画布上居中。

## 测试

使用 Node.js 运行 `npm --prefix extension test`。加载扩展后还需要在隔离 Chrome 中验证实际页面、站内导航、权限和阅读交互。纸纹来自项目的共享纹理生成器，使用经典哑光、原色、15% 强度，并从预乘 BGRA 转换为 PNG。

重新生成纸纹：运行 `cargo run --locked --release --bin export_textures -- <临时输出目录>`，然后运行 `python3 extension/export_texture.py <临时输出目录>/ClassicMatte-15.bgra extension/texture.js`。
