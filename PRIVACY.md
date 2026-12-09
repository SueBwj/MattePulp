# MattePulp 网页纸层隐私政策

生效日期：2026 年 12 月 6 日。

本政策适用于 MattePulp 网页纸层 Chrome 扩展，不适用于桌面程序。点击工具栏图标会打开扩展面板；当你在面板中选择纸张纹理、调整强度（15%–30%）或点击开启时，Chrome 临时允许扩展操作当前标签页，扩展在该页面显示、更换、调整强度或关闭纸纹。网页可能检测到覆盖元素。

扩展仅在当前设备通过 `chrome.storage.local` 保存所选纸张纹理和强度两项本地偏好，以便在其他标签页沿用；偏好不会跨设备同步，也不会自动为其他标签页开启纸层。扩展还在 `chrome.storage.session` 临时保存已开启标签页的标识、纹理和强度，以便在 Chrome 仍允许访问时刷新或导航后恢复；手动关闭、访问被拒绝、标签页关闭或浏览器重启后清除该状态。扩展不读取、保存或传输网址、页面标题、正文、Cookie、账号或浏览历史，不使用网址规则，不收集个人数据，也不联网传输数据或进行遥测。旧版保存的其他数据不会由新版访问、迁移或自动擦除；卸载扩展会清除该 Chrome 配置文件中的扩展存储，但不能保证清除备份中的残留。

扩展使用 `activeTab` 临时访问当前标签页，使用 `scripting` 在获准访问的顶层文档中运行包内代码，使用 `storage` 在本机保存纸张偏好和临时标签页状态。网站和 Chrome 自身在正常浏览中对数据的处理不属于本扩展的数据处理。

扩展对从 Google API 获得的信息的使用遵守 [Chrome 网上应用店用户数据政策](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)，包括[有限使用要求](https://developer.chrome.com/docs/webstore/program-policies/limited-use)。

请通过 [MattePulp 问题反馈](https://github.com/SueBwj/MattePulp/issues) 联系维护者。反馈公开可见，请勿提交真实浏览网址、账号信息或其他个人资料。政策更新将在此页公布，并更新生效日期。
