# 从另一台 Windows 机器接手 ZiCode Studio

[桌面开发计划](PLAN.md) · [项目规则](agents/project-management.md) · [分仓构建与发布](studio-apps.md) · [看板](https://github.com/users/ax2/projects/4)

接手界面工作前先看[独立应用与桌面共用界面](studio-ui-contract.md)。应用仓负责两端内容区和应用专属设置，主会话负责通用设置框架、SDK 及系统服务。将两端的样例、验证结果和差异记录在对应仓库。

发布 Windows 安装包前先看[双通道操作说明](windows-development.md)。开发版工作流只从 `stable` 启动，不要提交临时锁文件。

## 选择仓库与会话

下表保留首次交接时的版本。复现某次发行时，请从 [GitHub Releases](https://github.com/ax2/zicode-studio-desktop/releases) 选择对应标签，读取该标签下的七个 `studio-*.lock.json` 和 `scripts/pi-version.json`。主线可能已经合入下一版的修改，单看 `package.json` 版本号无法确认是否交付。

新机器安装前可按[安装指引](../README.md#下载与安装)核对 WinGet 已收录的正式版本。想复现指定版本时，请直接下载对应标签的安装包。开发版沿用日常资料，验收仍须使用[隔离配置](desktop-isolated-profile.md)。

一个桌面主会话维护平台、SDK、设置、宿主与发行。博客、浏览器、邮箱、备忘、视觉中心和工具中心分别在自己的仓库接手，按需克隆即可。各仓默认分支为 `main`。点击交接说明可直接查看启动命令、验证步骤、开发分支和未完成条件。

| 代码仓库 | 2026-12-27 正式基线 | 计划 | 交接 | 实时进度 |
| --- | --- | --- | --- | --- |
| [桌面](https://github.com/ax2/zicode-studio-desktop) | [v0.8.26](https://github.com/ax2/zicode-studio-desktop/releases/tag/v0.8.26) | [开发计划](PLAN.md) | 本页 | [Issue](https://github.com/ax2/zicode-studio-desktop/issues) · [PR](https://github.com/ax2/zicode-studio-desktop/pulls) |
| [博客](https://github.com/ax2/zicode-studio-blog) | [v0.1.6](https://github.com/ax2/zicode-studio-blog/releases/tag/v0.1.6) | [开发计划](https://github.com/ax2/zicode-studio-blog/blob/main/docs/PLAN.md) | [交接说明](https://github.com/ax2/zicode-studio-blog/blob/main/docs/HANDOFF.md) | [Issue](https://github.com/ax2/zicode-studio-blog/issues) · [PR](https://github.com/ax2/zicode-studio-blog/pulls) |
| [浏览器](https://github.com/ax2/zicode-studio-browser) | [v0.1.5](https://github.com/ax2/zicode-studio-browser/releases/tag/v0.1.5) | [开发计划](https://github.com/ax2/zicode-studio-browser/blob/main/docs/PLAN.md) | [交接说明](https://github.com/ax2/zicode-studio-browser/blob/main/docs/HANDOFF.md) | [Issue](https://github.com/ax2/zicode-studio-browser/issues) · [PR](https://github.com/ax2/zicode-studio-browser/pulls) |
| [邮箱](https://github.com/ax2/zicode-studio-mail) | [v0.1.5](https://github.com/ax2/zicode-studio-mail/releases/tag/v0.1.5) | [开发计划](https://github.com/ax2/zicode-studio-mail/blob/main/docs/PLAN.md) | [交接说明](https://github.com/ax2/zicode-studio-mail/blob/main/docs/HANDOFF.md) | [Issue](https://github.com/ax2/zicode-studio-mail/issues) · [PR](https://github.com/ax2/zicode-studio-mail/pulls) |
| [备忘](https://github.com/ax2/zicode-studio-notes) | [v0.1.6](https://github.com/ax2/zicode-studio-notes/releases/tag/v0.1.6) | [开发计划](https://github.com/ax2/zicode-studio-notes/blob/main/docs/PLAN.md) | [交接说明](https://github.com/ax2/zicode-studio-notes/blob/main/docs/HANDOFF.md) | [Issue](https://github.com/ax2/zicode-studio-notes/issues) · [PR](https://github.com/ax2/zicode-studio-notes/pulls) |
| [视觉中心](https://github.com/ax2/zicode-studio-visual-assets) | [v0.1.5](https://github.com/ax2/zicode-studio-visual-assets/releases/tag/v0.1.5) | [开发计划](https://github.com/ax2/zicode-studio-visual-assets/blob/main/docs/PLAN.md) | [交接说明](https://github.com/ax2/zicode-studio-visual-assets/blob/main/docs/HANDOFF.md) | [Issue](https://github.com/ax2/zicode-studio-visual-assets/issues) · [PR](https://github.com/ax2/zicode-studio-visual-assets/pulls) |
| [工具中心](https://github.com/ax2/zicode-tools) | [v0.1.1](https://github.com/ax2/zicode-tools/releases/tag/v0.1.1) | [开发计划](https://github.com/ax2/zicode-tools/blob/main/docs/PLAN.md) | [交接说明](https://github.com/ax2/zicode-tools/blob/main/docs/HANDOFF.md) | [Issue](https://github.com/ax2/zicode-tools/issues) · [PR](https://github.com/ax2/zicode-tools/pulls) |
| [Studio SDK](https://github.com/ax2/zicode-studio-sdk) | [v1.0.1](https://github.com/ax2/zicode-studio-sdk/releases/tag/v1.0.1) | [开发计划](https://github.com/ax2/zicode-studio-sdk/blob/main/docs/PLAN.md) | [交接说明](https://github.com/ax2/zicode-studio-sdk/blob/main/docs/HANDOFF.md) | [Issue](https://github.com/ax2/zicode-studio-sdk/issues) · [PR](https://github.com/ax2/zicode-studio-sdk/pulls) |

交接后以各仓的正式版本、开放 Issue 和 PR 最新提交为准。已发布基线可通过标签重现。草稿 PR 可能基于其他开发分支。修改前先看目标分支、作者正在做的任务和未合并依赖。

## 主仓首次启动

使用个人开发环境。准备 Git for Windows、GitHub CLI、Node.js 22、Bun 1.3.14、curl、Rust stable、Visual Studio C++ 桌面开发组件与 WebView2。独立仓的 Bun 版本见各自交接页。读取公开仓库与访问私人项目看板需要的权限不同，按机器独立配置。不要复制另一台机器的令牌、凭据、浏览器会话或运行资料。

在较短的空目录执行下面的命令。已有工作树时先运行 `git status --short --branch` 和 `git fetch origin`，保留本地差异及未推送提交。

```powershell
git clone --config core.longpaths=true https://github.com/ax2/zicode-studio-desktop.git
Set-Location -LiteralPath .\zicode-studio-desktop
Get-Content -LiteralPath .\AGENTS.md
bun scripts/project-status.mjs
gh issue list -R ax2/zicode-studio-desktop --state open --limit 100
gh pr list -R ax2/zicode-studio-desktop --state open --limit 100
bun install --frozen-lockfile
bun run apps:restore
bun run apps:verify
```

首次安装从公开的 GitHub Releases 恢复已锁定的 SDK 和应用源包。安装前无须克隆其他仓库。直连超时会自动核对同一版本的公开附件。若仍失败，按[源包恢复与离线缓存说明](studio-apps.md#本地构建)检查网络、锁文件和报错的缓存摘要，保留本机改动。主仓生成目录禁止直接开发应用。需要运行时执行 `bun run dev`，需要单份本地调试程序时执行 `bun run build:local`。磁盘预算、设计规范与检查命令见 [AGENTS.md](../AGENTS.md)。

## 工作交接

- 按仓库、Issue 和分支认领任务。若另一台机器仍在开发同一事项，先核对最新提交，避免重复改写。保留已提交但未合入主线的分支、验证记录和真实环境限制。
- 主会话优先核对[平台任务表](PLAN.md#接下来的桌面工作)。默认审计只读取桌面范围。需要查看共享看板中各应用的登记质量时可显式运行 `bun scripts/project-status.mjs --all-repositories --check-planning-fields`。
- 使用合成资料及隔离配置。新机器上的邮件账号、个人笔记、图库、模型服务和博客作者签名均需独立安排。工作区资料与构建缓存不随 Git 迁移。博客专属说明列出站点关联和交付方式。
- 界面变更保留真实截图与验证范围。推送代码、回读分支提交，回填 Issue 的成果及未验证项。暂停前检查当前仓与相关工作树，绝不靠清空本地工作来得到干净状态。

## 发布时

当前公开安装包以 [GitHub Latest](https://github.com/ax2/zicode-studio-desktop/releases/latest) 为准。Windows x64 集成示例见 [v0.8.28 发布单](https://github.com/ax2/zicode-studio-desktop/issues/1794)、[版本说明](releases/v0.8.28.md)和 [v0.8.27 发布单](https://github.com/ax2/zicode-studio-desktop/issues/1786)。

v0.8.28 锁定博客 0.1.8、浏览器 0.1.6、邮箱 0.1.7、备忘 0.1.9、视觉中心 0.1.7、工具中心 0.2.1 和 Studio SDK 1.1.1。可在「设置 → 软件更新」展开版本清单，与当前标签的七个 `studio-*.lock.json` 逐一核对。备忘的同步面板和样式由备忘仓维护。复核 [#1752](https://github.com/ax2/zicode-studio-desktop/issues/1752) 时，从备忘的「数据管理」和旧链接 `#/settings/notes-sync` 进入，检查未保存内容、隔离资料的只读提示和跨应用返回。

后续开发版使用包含 #1778 和 #1780 的已审核桌面基线。由 [#1760](https://github.com/ax2/zicode-studio-desktop/issues/1760) 追踪卸载器占用与重试，由 [#1761](https://github.com/ax2/zicode-studio-desktop/issues/1761) 追踪共用资料的五阶段实包验收。两项均需新的开发版安装记录。PDF 正文接收外部拖放的真实窗口检查仍见 [#1684](https://github.com/ax2/zicode-studio-desktop/issues/1684)。

按[正式源包集成步骤](studio-apps.md#发布与集成)执行。桌面只选择已发布的最新稳定包。版本号相同而摘要或提交变化、缺包、协议不兼容都要停止并调查。锁变更必须先评审、提交，再构建 Windows 候选。同一提交通过安装和启动验收后才能发布。构建期间若已有新稳定包，重新核对与构建，保留旧候选证据。发布后按源包清单、正式安装器和 Issue 记录交接。
