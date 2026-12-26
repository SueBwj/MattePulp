# MattePulp 网页纸层隐私政策

生效日期：2026 年 12 月 25 日。

本政策适用于 MattePulp 网页纸层 Chrome 扩展，不适用于桌面程序。点击工具栏图标会打开扩展面板；当你在面板中选择纸张纹理、切换色调、调整强度（0%–100%）或点击开启时，Chrome 临时允许扩展操作当前标签页，扩展在该页面显示、更换、调整强度或关闭纸纹。网页可能检测到覆盖元素。

扩展通过 `chrome.storage.local` 在本机保存所选纸张（`texture`）、强度（`intensity`）、色调（`tone`）和按纸张编号存放的质感设置（`paperFinishes`），以便在其他标签页沿用。质感设置包含预设（`preset`）、底色选择（`appearance`）和已保存的六项自定义数值（`custom`，如有）。自动适配使用浏览器提供的系统明暗偏好，不读取网页颜色或截屏。偏好不会跨设备同步，也不会自动为其他标签页开启纸层。

扩展通过 `chrome.storage.session` 临时保存已开启标签页的状态。以标签页编号组成的 `active-tab-<id>` 为键，记录纸张、强度、色调和该标签页使用的单纸质感（`finish`，如有）。刷新或导航后，只有 Chrome 仍允许访问时才会恢复纸层。手动关闭、访问被拒绝或标签页关闭时，扩展会尝试清除对应记录。浏览器重启时会清空会话存储。

如果自动恢复失败且会话记录无法删除或覆盖，扩展会尝试在 `chrome.storage.local` 中按标签页标识保存一个禁止恢复的标记（`revoked-tab-<id>`），以防后台进程重启后误用旧记录。再次手动开启或关闭该标签页时，扩展会尝试删除标记。若清理失败或浏览器异常退出，标记可能留在本机。

扩展不读取、保存或传输网址、页面标题、正文、Cookie、账号或浏览历史，不使用网址规则，不收集个人数据，也不联网传输数据或进行遥测。旧版保存的其他数据不会由新版访问、迁移或自动擦除；卸载扩展会清除该 Chrome 配置文件中的扩展存储，但不能保证清除备份中的残留。

扩展使用 `activeTab` 临时访问当前标签页，使用 `scripting` 在获准访问的顶层文档中运行包内代码，使用 `storage` 在本机保存纸张偏好和临时标签页状态。网站和 Chrome 自身在正常浏览中对数据的处理不属于本扩展的数据处理。

扩展对从 Google API 获得的信息的使用遵守 [Chrome 网上应用店用户数据政策](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)，包括[有限使用要求](https://developer.chrome.com/docs/webstore/program-policies/limited-use)。

请通过 [MattePulp 问题反馈](https://github.com/SueBwj/MattePulp/issues) 联系维护者。反馈公开可见，请勿提交真实浏览网址、账号信息或其他个人资料。政策更新将在此页公布，并更新生效日期。
