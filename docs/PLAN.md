# 桌面平台开发计划

[接手机器与各仓入口](HANDOFF.md) · [当前桌面 Issue](https://github.com/ax2/zicode-studio-desktop/issues?q=is%3Aissue+is%3Aopen) · [评审中的变更](https://github.com/ax2/zicode-studio-desktop/pulls) · [Project #4](https://github.com/users/ax2/projects/4)

2026-12-27 调整分工。桌面主会话负责平台、SDK、设置、原生接口、集成与 Windows 发行。六个独立应用各自管理需求、开发和发布。主线可以单独交付平台改动，也可以只集成最新的正式源包。旧里程碑的主攻方向不再限定桌面发布内容。

交付前按[Windows 正式版与开发版](windows-development.md)选择通道。开发版由桌面 `stable` 加 SDK 和六个应用的 `main` 组成。正式版继续锁定已发布的稳定源包。

## 接下来的桌面工作

桌面负责[共享模型设置和运行时](studio-models.md)。模型渠道可以独立于对话配置，应用通过 SDK 选择和使用模型。

以下是工作范围和切入点。按本仓实时优先级、依赖和可验证性选取任务，保留原 Issue 中的验证要求。表中方向可以在同一版本交付，各行没有固定的版本对应关系。

| 方向 | 可接续的工作 | 验收重点 |
| --- | --- | --- |
| 桌面架构与性能 | [Rust 模块拆分](https://github.com/ax2/zicode-studio-desktop/issues/778)、[编译时间](https://github.com/ax2/zicode-studio-desktop/issues/549)、[启动与托盘恢复](https://github.com/ax2/zicode-studio-desktop/issues/1090) | 保持公共协议与权限边界，在同一台 Windows 设备复测启动、首屏和恢复 |
| SDK 与宿主 | [SDK 计划](https://github.com/ax2/zicode-studio-sdk/blob/main/docs/PLAN.md)、[接入记录](https://github.com/ax2/zicode-studio-desktop/issues/1725)、[前端生成入口](https://github.com/ax2/zicode-studio-desktop/issues/781) | 共享组件和生命周期在 SDK 仓验证，系统能力和适配器在桌面仓验证 |
| 设置与模型 | [模型渠道与可用模型发现](https://github.com/ax2/zicode-studio-desktop/issues/1091)、[凭据范围与图像服务](https://github.com/ax2/zicode-studio-desktop/issues/53) | 保留已有配置，隔离凭据及调用范围。模型目录验证与真实推理分开 |
| Windows 与资料 | [登录启动](https://github.com/ax2/zicode-studio-desktop/issues/1278)、[文件关联及右键菜单](https://github.com/ax2/zicode-studio-desktop/issues/1421)、[备份恢复](https://github.com/ax2/zicode-studio-desktop/issues/31)、[更新占用提示](https://github.com/ax2/zicode-studio-desktop/issues/1342) | 使用隔离账号，检查同名项目保护、重启、升级和回读。保留未验收场景 |
| 插件与本机能力 | [ZiDevTools 全工具协议](https://github.com/ax2/zicode-studio-desktop/issues/26)、[大文件输入与输出](https://github.com/ax2/zicode-studio-desktop/issues/1226)、[按需应用](https://github.com/ax2/zicode-studio-desktop/issues/803) | 桌面提供安装、授权、执行、取消、隔离、持久化和系统入口，具体工具由提供方维护 |
| 交付与运行时 | [安装包签名](https://github.com/ax2/zicode-studio-desktop/issues/780)、[验证范围](https://github.com/ax2/zicode-studio-desktop/issues/1065)、[Pi 升级评审](https://github.com/ax2/zicode-studio-desktop/pull/1728) | 保留安装和真实启动检查，按锁核对内嵌运行时。评审分支不代表已交付 |

## 如何选取工作

1. 阅读 [AGENTS.md](../AGENTS.md)，在主仓运行 `bun scripts/project-status.mjs`。在 [Project #4](https://github.com/users/ax2/projects/4) 按原生 Repository 字段筛选 `ax2/zicode-studio-desktop`，按目标 Issue 的最新内容、依赖和负责会话决定切入点。SDK 改动从 [SDK 仓库](https://github.com/ax2/zicode-studio-sdk) 接续。
2. 每项开发建立独立 Issue，关联所属仓的编号里程碑和模块。历史数据、原生接入和平台权限仍由主仓维护。跨仓仅记录具体接口缺口及对应验证，避免复制应用待办。
3. 分仓里程碑名称相同时保留各自的日期和历史。应用没有发布新版本时继续使用它的最新稳定版。应用仓即使仍有开放任务或草稿 PR，桌面也可独立推进。
4. 发布前按[集成步骤](studio-apps.md#发布与集成)选取已发布的六个应用和 SDK，确认稳定标签、提交、协议和摘要一致。新版本以实际测试过的锁文件为准。旧版发行说明仍可按原口径复核。

## 阶段边界

[桌面 v0.8.26](https://github.com/ax2/zicode-studio-desktop/releases/tag/v0.8.26) 是本次交接时的公开基线。[独立发布规则与交接工作](https://github.com/ax2/zicode-studio-desktop/issues/1748) 从后续版本生效。开发期间保留版本号，只有明确安排正式发布才创建标签。桌面候选、应用草稿、线上博客和个人数据分别管理。
