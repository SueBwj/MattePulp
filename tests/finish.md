# 纸纹质感接入与像素验收

## 本机配置

在现有设置中增加可选对象 `paperFinishes`，按 `extension/catalog.js` 与 `texture::KINDS` 的稳定 ID 索引。以下为局部示例。

```json
{
  "paperFinishes": {
    "ClassicMatte": {"preset":"fine","appearance":"auto","custom":[115,90,88,24,30,8]},
    "RicePaper": {"preset":"custom","appearance":"dark","custom":[130,125,92,65,10,0]}
  }
}
```

- `preset` 依次为 original 原版、adaptive 明暗适配、fine 细腻低噪、coarse 粗颗粒、fiber 自然长纤、custom 自定义。缺失、未知或自定义无有效数组时显示原版。旧设置无须写回。
- `appearance` 为 auto、light 或 dark，缺省 auto。只使用系统或界面外观，不采集屏幕或网页内容。只有适配量大于零时底色变化才需要重算。
- `custom` 保存最后确认的六个整数百分数，顺序为纹理尺度 50 至 250、颗粒反差 0 至 200、纸底浓度、纤维密度、明暗适配、颗粒柔化，后四项 0 至 100。预设参数和边界样例见 [finish.json](finish.json)。数组长度或任一数值无效时忽略整个数组。单项错误不应丢弃其他纸张或旧设置。
- 读取当前纸用 Rust 的 `Finish::read(&settings["paperFinishes"][id])` 或 JS 的 `readFinish(paperFinishes?.[id])`。合并草稿用 `Finish::store` 或 `withFinish`，传入纸张映射和单纸完整选择。保留未知字段。切预设时省略 custom 可沿用已存值。还原只将当前纸切回 original 和 auto，保留已保存自定义以便重选。
- 所有预览都在草稿上操作。取消、Esc 或关闭时撤回预览。保存失败明确提示并保留上次成功的配置，写入成功后再确认。沿用平台已有持久化与恢复机制。Chrome 仅在本机保存，不扩展当前标签授权。离线试纸间只按用户操作导入导出。
- 质感变更不写 intensity、tone、enabled、定时、打盹或排除项。原强度 15、20、30 显示为 50%、67%、100%，实际合成始终用原强度除以 30。仅在用户操作强度滑杆后才按界面值乘 0.3 换算。不得将 20 回写为 20.1。

## 纹理层

使用中性 512 × 512、标称 30% 的原始纹理。原版和仅尺度变化的情况沿用原有纸张与色调路径。其余情况只处理纸纹，禁止重复着色。纸底浓度已乘入逐像素 alpha。绘制时横纵周期乘以尺度除以 100，按新周期计算滚动偏移。只对纸纹层采样，保持文字和其他内容原有清晰度。

| 入口 | 接入条件 |
| --- | --- |
| Windows | 在选纸器和覆盖层复用 `sue_paper::finish::TileCache::tile`。按纸缓存中性底图，闭包在未命中时提供新副本。处理返回 None 的异常输入。保留原有启用范围和预览回滚。 |
| macOS | 静态库导出下面的 C 接口，在 NativeBridge.h 声明并从 Overlay.swift 对中性副本调用。色调编号原色 0、微暖 1、暖纸 2，传入已解析的深浅布尔值，返回 false 时保留旧图。 |
| Linux | GTK 现有归档只有预着色图和 Python。使用中性 Original.bgra。可用 `cargo rustc --release --locked --lib --crate-type cdylib` 在目标平台构建，并从包内通过 ctypes 绑定相同接口。采用此方案时同步更新归档清单、架构标记和测试，避免在 Python 主线程逐像素循环。 |
| Chrome 与离线试纸间 | 将 extension/finish.js 纳入 ZIP 白名单与离线内嵌脚本。每个活跃渲染器复用一个 `createFinishRenderer()` 实例，传入纸 ID、返回直通 RGBA 的同步函数、色调名、单纸条目和深色布尔值。返回 null 时沿用旧路径，否则使用返回的 Uint8ClampedArray。独立注入的函数无法捕获模块变量，需显式传入所需数据或在已有授权环境加载模块。 |

```c
bool matte_apply_finish(uint8_t *pixels, size_t len, uint8_t tone,
                        const uint8_t knobs[6], bool dark);
```

原生缓冲区必须是预乘 BGRA，长度 1048576 字节，调用一次即包含色调。禁止在处理后的缓冲区重复叠加。Swift、Python 调用方按纸、色调、后五项参数及有效深浅缓存结果。尺度和强度改变只需重新合成。收到变更事件再绘制，拖动时合并请求，丢弃过期异步结果。沿用应用已有授权、暂停、定时和排除判断。

## 复验

```sh
cargo test --locked --test finish
cargo run --release --locked --bin export_textures -- target/linux/Textures --base-tones
node --test tests/paper.test.mjs
cargo run --release --locked --example finish_tiles
MATTEPULP_NATIVE_TILES=1 node --test tests/finish.test.mjs
```

向量坐标从左上角起，以像素计。每行 bgra 的两个十六进制字符串依次对应系统浅色和深色，逐点拼接预乘 BGRA 四字节。手动底色覆盖系统。完整比对读取 target/finish 下每例的两张原生图，JS 从扩展 PNG 解码后再预乘比较。计时用发布构建，报告 11 次中位数，不含中性图生成、复制、合成与窗口重绘。
