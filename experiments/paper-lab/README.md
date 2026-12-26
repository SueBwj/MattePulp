# MattePulp 离线纸纹实验室

使用 Node.js 22，在仓库根目录运行以下命令，无需安装依赖。

```sh
node --test experiments/paper-lab/build.test.mjs
node experiments/paper-lab/build.mjs
```

构建需要同目录下的 `index.html` 模板。用浏览器打开生成的
`experiments/paper-lab/paper-lab.html`。可以单独复制这个文件离线使用，
无需本地服务器。修改模板后重新构建，生成的 HTML 不纳入版本控制。

## 比较纸纹

选择纸张、色调和共同强度。100% 使用基准 PNG 自带的透明度，50% 将其减半。
原屏隐藏两层纸纹。分屏时可用鼠标或触摸拖动分界线，也可以聚焦后用左右方向键、
Home 和 End 调整。点击已选中的“分屏对比”可回到中线。

“与 A 同参数”将 B 调回现版，随后可单独调整尺度、颗粒、纸底、纤维、明暗适配
和柔化。“查看参数”选中参数文本，方便复制。明暗适配只依据本页的浅色或深色模式。

点击阅读正文即可编辑。三个样张各自保留本次打开期间的文字。“重置”回到默认预览
并保留编辑，“恢复样文”只还原当前样张。刷新或关闭后编辑会丢失。

## 离线回归

构建后指定本机 Chrome 路径运行浏览器测试。例如在 macOS 上运行

```sh
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node --test experiments/paper-lab/browser.test.mjs
```

测试复用仓库的临时 Chrome 配置，模拟断网并通过 `file://` 打开构建结果。
覆盖八款纸纹的像素采样、三种色调、预设、各项调节、样文编辑、分屏和手机布局。

## 数据来源

模板在内联脚本中保留一次 `const plates=__PLATES__`。构建脚本按
`extension/textures.js` 的 `TEXTURES` 顺序注入八个 `{id, label, png}` 对象。
`png` 是 512 × 512 基准图的纯 base64 字符串，加载图片时才加上
`data:image/png;base64,` 前缀。测试在内存中校验注入结果和图片数据。
