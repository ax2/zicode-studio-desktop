# ZiCode Studio Desktop v0.8.23 交接

## 从哪里接手

最新公开版本是 [v0.8.22](https://github.com/ax2/zicode-studio-desktop/releases/tag/v0.8.22)。本轮在 Windows 开发，v0.8.23 尚未发版。以 GitHub 的 `origin/main` 为开发基线。本机交接时核对的主线是 `599f7722`。日常目录 `D:\work\zicode-studio-desktop` 的本地 `main` 落后，保留原状。

- [GitHub Project #4 的 v0.8.23 视图](https://github.com/users/ax2/projects/4/views/57)是版本范围、优先级和状态的入口。接手时先核对是否有用户后来调整。
- [PR #1520](https://github.com/ax2/zicode-studio-desktop/pull/1520) 已合入。包含 #1489 窗口控制、#1512 紧凑的笔记界面、#1513 邮件链接安全确认。
- [PR #1521](https://github.com/ax2/zicode-studio-desktop/pull/1521) 已合入。包含 #1508 邮箱分栏尺寸、#1511 邮箱顶部操作、#1514 笔记快捷访问、#1515 数据管理、#1517 笔记本树和 #1518 标签树。准确提交的 Windows 轻量检查通过，另有本机前端测试、笔记库和 SQLite 回读证据，逐项记录已写入 Issue。两批 Issue 尚待统一的发行候选验证。

## 待续接的源码

交接分支保存暂停时的原始提交，接手时从当前 `origin/main` 起新分支，再按下表选择提交。#1507、#1509、#1510 都改动邮箱入口或阅读区，适合在一个批次处理冲突并集中验证。旧基线 `8d046229` 与合并提交 `599f7722` 源码树相同。

| Issue | 交接分支 | 续接提交 | 已知范围与下一步 |
| --- | --- | --- | --- |
| [#1519](https://github.com/ax2/zicode-studio-desktop/issues/1519) | `handoff/v0.8.23-workspace` | `ff9b03f5` | 新自动化和已连接图标。图标在 20 px 下做了明暗预览，紧凑栏测试通过，待验证 Windows 实际界面。 |
| [#1509](https://github.com/ax2/zicode-studio-desktop/issues/1509) | 同上 | `44082a56`、`3f4f4250` | 已实现完整服务端回执后的原地状态更新，以及不确定回执后的读回。回归调整后定向测试 200 通过、1 失败。失败的是 `GmailInbox.test.tsx` 的暂时断线重试用例，观察到比预期多一次请求，原因待定位。自动标记策略、搜索详情操作、真实提供方验收仍待完成。 |
| [#1505](https://github.com/ax2/zicode-studio-desktop/issues/1505) | 同上、`handoff/v0.8.23-notes-schedule` | 先 `328b5ced`，再 `116b0838` | 手动同步设置和旧链接已移入笔记。周期同步现有提交只保存授权、配置版本与运行状态的开发中代码。接手需完成调度、用户授权和停用失效接线，用合成环境验证，不使用日常笔记库。 |
| [#1507](https://github.com/ax2/zicode-studio-desktop/issues/1507) | `handoff/v0.8.23-mail-attachments` | `7c27f6b3` | 附件上移及预览的源码检查点。续接需复核预览权限、大小限制、错误提示和下载回退，验证 Gmail、阿里邮箱及缓存阅读入口。 |
| [#1510](https://github.com/ax2/zicode-studio-desktop/issues/1510) | `handoff/v0.8.23-mail-list` | `fa9265c5` | Gmail、阿里邮箱和搜索共用列表与阅读布局。续接需更新入口调整涉及的测试，集中验证搜索返回、原目录滚动位置、窄窗返回和刷新。 |
| [#1506](https://github.com/ax2/zicode-studio-desktop/issues/1506) | `handoff/v0.8.23-blog-settings` | `cc2af5c9` | 发布设置入口及旧链接已迁移，前端合成测试有证据。需把站点级偏好接到实际发布流程并验证 Rust 端。使用合成仓库验证，生产站点发布仍需确认。 |

## 验证与发版

从仓库的 [AGENTS.md](../../AGENTS.md)、[项目管理约定](project-management.md) 和 [磁盘预算](disk-budget.md) 开始。独立任务按 Issue 并行，开发阶段优先做本机定向检查，再按批跑 Windows 检查。需要人工验证的原生界面项目由主会话统一汇总。默认只构建 Windows，复用一份构建结果和 Cargo 缓存，无需默认复验上一版升级包。Windows 本机曾遇到 MSVC `D8050`，按相关范围运行实际模块测试或复用已有 GitHub Windows 检查，避免重复完整构建。

版本沿 GitHub Project 顺序推进。用 `bun scripts/project-status.mjs --check-release-capacity` 核对。每个未发布里程碑保留编号和视图，至少五个待发布版本，每版至少 11 项实际完成并首次交付的内容。受阻项及时调整到后续版本，已完整验证的后续项可提前。上述交接分支尚未合入或发版，逐项完成验证后再同步状态。

## 本机归档

以下为历史代码或仅适用于旧环境的测试脚本，已单独提交在本机，接手 v0.8.23 时无需整合。旧测试输出留在原目录。

| 本机分支 | 提交 | 内容 |
| --- | --- | --- |
| `feat/1095-alibaba-seen` | `45c8ba38` | 历史阿里邮箱标记实现 |
| `release/v0.8.20` | `bd00e855` | 历史 v0.8.20 草稿 |
| `feature/gmail-v069` | `07bad563` | 早期 Gmail 实现和本机测试脚本 |
| `archive/local-mail-registry-scripts` | `230c0786` | 旧邮箱注册表测试脚本 |
| `archive/local-mail-e2e-script` | `5cc529cf` | 旧邮箱本机端到端构建脚本 |
