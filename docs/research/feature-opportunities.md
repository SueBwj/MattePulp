# MattePulp 新功能调研

优先验证 **一键暂看原屏**，其次是 **网页阅读标尺**。**分屏强度** 等选屏方案稳定后再试，避免重做显示器识别。

基线为抓取的 [origin/main 代码快照](https://github.com/SueBwj/MattePulp/tree/0dc3feb3d18d5078368a2dc6def7045a675ca756)（`0dc3feb3d18d5078368a2dc6def7045a675ca756`）。核查时，[公开 Issues（含已关闭）](https://github.com/SueBwj/MattePulp/issues?q=is%3Aissue) 共 0 条。下文外部反馈只说明类似场景存在，无法推断本项目需求量。结论来自源码，未实测发布包。

## 五项能力核查

| 能力 | 主线现状与代码位置 |
| --- | --- |
| 全局快捷键 / 暂看原屏 | 未见全局热键或按住暂隐。Windows、macOS 有开关及 5、15 分钟打盹，见 `src/windows_app.rs:358-379`、`macos/AppController.swift:516-552`。Chrome 的 `extension/manifest.json` 未声明 commands。 |
| 显示器独立设置 | 每屏建层，共用外观。见 `src/windows_app.rs:182-201`、`macos/AppController.swift:155-167`、`linux/mattepulp.py:306-380`。未合并的 [PR #14](https://github.com/SueBwj/MattePulp/pull/14) 可选择覆盖哪些屏，未提供各屏独立强度。 |
| 应用规则 | Windows、macOS 已按前台应用排除，命中时统一隐藏所有屏的纸层，见 `src/windows_app.rs:205-244`、`macos/AppController.swift:170-195`。未合并的 [PR #15](https://github.com/SueBwj/MattePulp/pull/15) 已提出按应用覆盖纸纹和强度。[Chrome 按标签页启用](../../extension/README.md)，无站点规则。 |
| 阅读行引导 | 未见行标尺。网页层是全屏平铺、点击穿透的 Canvas，见 `extension/overlay.js:90-107`。[隐私政策](../../PRIVACY.md) 明确不读正文。 |
| 重复叠加提示 | `src/instance.rs`、`macos/AppController.swift:66-69` 限制同配置目录重复启动，`extension/overlay.js:135-145` 替换旧层。未见桌面与扩展同时开启的检测或提示。现有权限没有原生通信，走 [Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) 需另装主机并声明权限。可在普通网页依次单开、双开、关掉一端，观察残留纸纹。 |

## 建议先做的三个小实验

1. **截图或核色前暂看原屏。** [f.lux 用户](https://forum.justgetflux.com/topic/7852/registry-key-for-disabled-enabled-status) 反馈自动停用赶不上截图，弹窗还会遮挡。先试 Windows 自选热键，隐藏桌面纸层 10 秒，再按提前结束，不弹窗。[RegisterHotKey](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-registerhotkey) 要处理占键和连发。只撤销本程序的桌面层，网页层和系统调色仍可能生效。**验证** 在同一张色卡上连续触发两次，确认焦点不变。再试暂隐中切入排除应用，到时应继续隐藏。
2. **滚动长文时用横带定位。** [Readest #3011](https://github.com/readest/readest/issues/3011) 描述滚动或移开视线后容易丢行。[Edge 行聚焦](https://support.microsoft.com/en-gb/education/learning-accelerators/use-immersive-reader-in-microsoft-edge-1) 可按文本行移动。Chrome 先试固定在视口的高度可调的横带，用户滚动正文穿过横带，无需解析文本，无法保证对齐真实行。**验证** 同一长文在 100% 和 150% 缩放下交替开关，比较中断后找回目标句的时间和错行次数，确认仍能选字、点击链接。
3. **双屏都铺纸，分别调浓淡。** [f.lux 用户](https://forum.justgetflux.com/topic/7343/disable-based-on-monitor-app) 希望副屏看视频时不受主屏前台应用影响，PR #14 的选屏方案可满足这一点。[另一位用户](https://github.com/duxlabs-dev/dux-shell/issues/418#issuecomment-3407236034) 希望分屏记住亮度控制设备。纸纹强度是否也需分屏保存，仍待验证。沿用 #14 的身份机制，仅覆盖强度，参考 [Windows 显示器接口名](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-enumdisplaydevicesw)。**验证** 两屏分别设 20% 和 60%，交换主屏、拔插后重连。强度应跟随设备，身份不明时不套用其他屏的值。
