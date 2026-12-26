# MattePulp 离线纸纹实验室

使用 Node.js 22，在仓库根目录运行以下命令，无需安装依赖。

```sh
node --test experiments/paper-lab/build.test.mjs
node experiments/paper-lab/build.mjs
```

构建需要同目录下的 `index.html` 模板。用浏览器打开生成的
`experiments/paper-lab/paper-lab.html`。可以单独复制这个文件离线使用，
无需本地服务器。修改模板后重新构建，生成的 HTML 不纳入版本控制。

模板在内联脚本中保留一次 `const plates=__PLATES__`。构建脚本按
`extension/textures.js` 的 `TEXTURES` 顺序注入八个 `{id, label, png}` 对象。
`png` 是 512 × 512 基准图的纯 base64 字符串，加载图片时才加上
`data:image/png;base64,` 前缀。测试在内存中校验注入结果和图片数据。
