# ZiCode Studio Desktop · v0.8.8 交接

交接日期：2026-12-09。恢复工作前先读 [`AGENTS.md`](../../AGENTS.md)、[项目执行规则](project-management.md)，再运行 `bun scripts/project-status.mjs --check-milestones --check-planning-fields`。优先级和范围以 [GitHub Project #4](https://github.com/users/ax2/projects/4) 为准。

## Windows 交付

- v0.8.8 发布单 [#1039](https://github.com/ax2/zicode-studio-desktop/issues/1039)；冻结源码 `8368a59f31b61f0db1cb6f96bf0f95f19f3551f5`，包含公开 v0.8.7 的源码。
- 唯一带来源证明的候选：[运行 48205819481](https://github.com/ax2/zicode-studio-desktop/actions/runs/48205819481) 第一次尝试，安装器和独立回执分别为工件 `16239757548`、`16240566222`。已核对两份来源证明和随包／独立回执。Windows x64 NSIS 371,050,610 字节，SHA-256 `dd049ea409977b121637bb170cb52c5304df1d417682163174712870b23e782d`。
- [正式发布作业](https://github.com/ax2/zicode-studio-desktop/actions/runs/48213992206)成功，[v0.8.8](https://github.com/ax2/zicode-studio-desktop/releases/tag/v0.8.8) 于 2026-12-09 02:53:49 UTC 公开。公开标签目标、安装包字节数和 SHA-256 与候选一致。本版因共享架构改动跑全量，检查本版安装、启动及实际资产；未下载上版安装包做升级回放。
- 博客 [#1021](https://github.com/ax2/zicode-studio-desktop/issues/1021)／[#1022](https://github.com/ax2/zicode-studio-desktop/issues/1022) 已关闭：同一验签候选在真实 Studio 和原生目录选择器上验证外部 Astro 三文件与站内 Hugo 八文件，覆盖取消、复核、授权重选、拒绝冲突和变更、两次重发、重启回读。内置 Astro AppContainer 在本机的拒绝访问是单独的已知验收缺口；普通桌面博客验收不替代它。

## 下一阶段

| 项目 | 已完成范围及下一步 |
| --- | --- |
| v0.8.9 浏览器 [#6](https://github.com/ax2/zicode-studio-desktop/issues/6)、[#566](https://github.com/ax2/zicode-studio-desktop/issues/566) | [#1080](https://github.com/ax2/zicode-studio-desktop/pull/1080) 已合入：同一下载确认取消后清除旧错误，544 项浏览器前端测试通过。旧原生操作没有可靠终态的情况保持开放；不得用同 URL 或超时替代终态或复用授权。 |
| 桌面架构 [#778](https://github.com/ax2/zicode-studio-desktop/issues/778) | [#1060](https://github.com/ax2/zicode-studio-desktop/pull/1060) 的 Inbox 拆分和 [#1079](https://github.com/ax2/zicode-studio-desktop/pull/1079) 的自动化列表拆分已合入。后者未进入 v0.8.8 候选，原生调用留 v0.8.9 同批核对。 |
| 定向测试 [#1065](https://github.com/ax2/zicode-studio-desktop/issues/1065) | 可信公开基线、固定规划和执行、回执及非发布试验已合入。默认正式门槛仍全量。需要能创建 AppContainer、具备锁定 Astro 离线工具链的 Windows 环境，取得定向测试全部真实通过的同源回执后再评估启用。 |
| 构建效率 [#549](https://github.com/ax2/zicode-studio-desktop/issues/549) | Windows Rust、Bun 与嵌入运行时共享缓存已使用，v0.8.8 候选证实恢复命中。跳过独立 `cargo check` 的非发布试验未测出净收益，没有切换默认设置。 |
| 博客跨机 [#775](https://github.com/ax2/zicode-studio-desktop/issues/775)／[#779](https://github.com/ax2/zicode-studio-desktop/issues/779) | 本地博客交付完成；真实 GitHub 两机续写仍需授权测试远端和第二台设备，保持受阻。只用合成站，不访问日常站点。 |
| 工具后续 [#28](https://github.com/ax2/zicode-studio-desktop/issues/28)／[#803](https://github.com/ax2/zicode-studio-desktop/issues/803) | [文本统计报告另存 #1061](https://github.com/ax2/zicode-studio-desktop/pull/1061)、[网页监控独立 View #1062](https://github.com/ax2/zicode-studio-desktop/pull/1062) 已推送草稿。前者仍需原生另存与真实 Host 验收；后者仍需宿主信任、原入口、撤权和回退。 |

继续默认只构建 Windows，复用单一 Cargo target 与已有候选。运行和验收使用隔离资料；真实账号、生产站点、用户素材和付费模型仍按原授权边界处理。已存在的历史工作树及未提交工作应由其原任务继续核对，不作为交接清理对象。

已按用户授权清理 8 个本轮创建、无独有改动的本地工作树，逻辑文件合计 939,075,060 字节；对应分支和远端提交保留。自动化列表的证据已独立归档并逐文件核对。留有验收证据的博客、仍有草稿 PR 的工具切片及历史工作树继续保留。

按交接指令，上线后暂停原会话的持续推进和发布监看。接手会话从实时 Project 优先级继续，不沿用已完成版本的监看。
