# ZiCode Studio Desktop

[桌面开发计划](docs/PLAN.md) · [跨机接手与各仓入口](docs/HANDOFF.md) · [独立应用与 SDK 集成](docs/studio-apps.md)

ZiCode Studio Desktop 是一款以 Windows 为首要交付平台的本地优先开发者桌面应用。它把浏览器、笔记、邮箱、视觉资产、AI 协作和开发工具放在同一个工作台中，使用 Tauri 2、Rust Host、React 和内嵌 [Pi](https://github.com/earendil-works/pi)。macOS 和 Linux 保留长期支持方向，默认不构建或验收。

## 下载与安装

Windows 10/11 x64 用户可从 GitHub 下载文件名以 `_x64-setup.exe` 结尾的安装包。手动升级或切换通道前，请备份重要资料、保存工作并从托盘退出 Studio。

- [正式版 ZiCode Studio Desktop](https://github.com/ax2/zicode-studio-desktop/releases/latest) 适合日常工作，使用已发布并验证的 SDK 和六个应用源包。
- [开发版](https://github.com/ax2/zicode-studio-desktop/releases?q=dev-) 用于试用桌面 `stable` 与七个子仓 `main` 的组合。[切换通道](docs/windows-development.md)会原位替换桌面程序，沿用日常数据与配置。

Windows 安装包内置 Pi、Bun、PortableGit（Git 与 Bash）和 WebView2 离线安装器。默认只构建和发布 Windows。历史 macOS/Linux 包可从[全部 Releases](https://github.com/ax2/zicode-studio-desktop/releases) 查找。

在「设置 → 软件更新」查看当前通道的发行说明并下载完整安装包。校验通过后，保存工作并点击「安装并退出」完成同通道升级，继续使用原资料目录。旧版如缺少此入口，可按[升级说明](docs/AUTO_UPDATER.md)手动安装。

### 用 WinGet 安装或升级正式版

ZiCode Studio 只向 WinGet 提交正式版。**正在使用开发版时，请通过应用内更新保留当前通道。** 微软审核和软件源同步需要时间。先在 PowerShell 中查询可用版本，这一步不会安装软件。

```powershell
winget show --id ZiCode.Studio --exact --source winget --versions
```

下列命令使用软件源中适用于本机的最新版本，按使用场景选择一条即可。如果软件源仍是旧版，可直接下载 [GitHub 最新正式版](https://github.com/ax2/zicode-studio-desktop/releases/latest)。

| 场景 | PowerShell 命令 |
| --- | --- |
| 首次安装 | `winget install --id ZiCode.Studio --exact --source winget` |
| 升级已安装的正式版 | `winget upgrade --id ZiCode.Studio --exact --source winget` |

### 核对桌面和内置组件版本

打开「设置 → 软件更新」查看当前通道、桌面版本和内置 Pi 版本。从 v0.8.28 起，展开「内置应用与 SDK」即可离线查看并复制六个应用和 SDK 的版本与提交。

| 要核对的内容 | 查看位置 |
| --- | --- |
| 当前源码构建使用的 Pi | [源码锁文件](scripts/pi-version.json) 的 `version` 字段 |
| 指定发行版使用的 Pi | 对应 Git 标签下的 `scripts/pi-version.json`。例如 [v0.8.28 的锁文件](https://github.com/ax2/zicode-studio-desktop/blob/v0.8.28/scripts/pi-version.json) 固定为 [Pi 1.12.0](https://github.com/earendil-works/pi/releases/tag/v1.12.0) |

维护资料见 [Windows 候选构建与回执核对](docs/windows-packaging.md#候选构建与回执核对)、[WinGet 分发与验证](docs/windows-packaging.md#winget-正式版分发)和 [2026-11-18 的 Pi 兼容性记录](docs/iterations/2026-11-18-pi-stable-audit.md)。

## 开始使用

1. Windows 默认打开浏览器。可在浏览器设置中改为启动时打开工作台。
2. 用左侧入口打开笔记、视觉资产、工具或 AI 会话。快捷工具、工具中心的浏览/搜索和 Windows 托盘提供工具直达入口；翻译也可从托盘打开。
3. 使用 AI 前，在设置中配置模型渠道及一个或多个模型。浏览器的「读取页面」面板可选择「浏览器模型」，默认「跟随 Pi」；也可为浏览器独立选择模型，不改写 Chat 默认。只有点击「发送网页并提问/总结」才发送已查看的快照，原有对话草稿入口保留。
4. 从左侧「视觉资产」打开图库。在生图/换装的「图像模型设置」中保留手动端点和本地服务配置，也可保存多个命名模型并切换。保存或切换不生成图片，实际提交仍需确认。[模块模型用法与边界](docs/module-model-routing.md)

## 主要功能

- **浏览器** · Windows 使用独立的 WebView2 网页视图。支持多标签、地址栏搜索、书签与 HTML 导入导出、历史、下载、页面查找、缩放和会话恢复。macOS 和 Linux 的内置网页引擎仍待交付。[浏览器需求与验收](docs/browser/requirements.md)
- **笔记** · 通过笔记本整理 Markdown 笔记、附件和网页剪藏。剪藏保留来源网址，笔记存放在工作区。可在设置中登记 WebDAV 连接与独立系统凭据，核对目标后手动执行加密同步或取消任务；冲突选择界面与真实云服务验证仍在推进。[同步配置与当前边界](docs/notes/cloud-sync-settings.md) · [后端同步进度](docs/iterations/2026-11-04-notes-vault-sync.md)
- **邮箱** · 在工具中心搜索「邮箱」即可打开或固定入口。可离线搜索当前或全部账号的已下载邮件，缓存清理按账号确认并保留草稿。线上登录及投递分别跟踪。[阿里邮箱](https://github.com/ax2/zicode-studio-desktop/issues/115) · [Gmail](https://github.com/ax2/zicode-studio-desktop/issues/116)
- **博客** · 在本地签出的博客源码库中写作、编辑、维护分类和标签，审核选中的文件后通过 GitHub 同步。Astro 支持 `src/content/blog` 的 Markdown/MDX，首页推荐使用站点提供的 `HOME_PICKS`。Hugo 支持根目录的 `hugo.toml`、`hugo.yaml`、`hugo.yml` 或 `hugo.json`，可编辑默认 `content` 下 `posts`、`post` 或 `blog` 中的 YAML Markdown 文章，新文章默认是草稿。Hugo 的 TOML/JSON 文章元数据、主题推荐规则和图片随文同步仍需使用站点原有流程。[博客使用说明](docs/blog-local-build.md)
- **AI 协作** · 使用内嵌 Pi 管理对话和工具调用，支持自定义模型渠道、API 地址和协议。可以先审阅网页正文、选区和多标签内容，再放入对话草稿。浏览器可独立选择 Pi 注册表中的模型；视觉图像服务保留单独配置与凭据，不凭模型名称推断生图能力。浏览器所选模型不可用时会报错，不悄悄回退到其它模型。Agent Inbox 支持飞书和企业微信智能机器人的官方长连接。
- **工具与桌面入口** · 常用工具可从快捷工具、可搜索的工具中心和 Windows 托盘直接打开。支持文字翻译、Windows 资源管理器文件/文件夹入口、本机文件多选，以及经确认后的原文件工具接力、校验和另存；插件不会因打开入口就自动读取文件。ZiDevTools 逐项接入和验收范围以清单为准。[ZiDevTools 接入清单](docs/plugins/devtools-all-tools.md) · [获取并校验插件](docs/plugins/devtools-public-delivery.md)
- **工作台** · 默认工作区提供会话、文件、任务、终端和产物管理。日常界面使用简化导航，内部保留工作区、会话和权限边界。

视觉资产中心是长期核心模块。左侧“视觉资产”入口可打开本地图库、导入和预览图片；生图、换装及已保存的图像模型使用各自的参数与确认流程，切换模型保留现有图片和任务。动画面板可以导出带多行配文的 GIF。角色、文稿模型审核等高级流程仍按开发记录逐项验收，不能将单项可用等同于全部规划完成。[视觉资产中心开发记录](docs/visual-assets/development.md)

## 数据与凭据

应用数据保存在独立于安装包和版本号的位置。Windows 默认运行资料位于 `%LOCALAPPDATA%\zicode`，系统资料位于 `%USERPROFILE%\.zicode`，笔记和附件位于工作区的 `.zicode\notes`。升级后继续使用原配置和工作区。开发验证可传入 `--isolated-profile <绝对路径>`，普通隔离模式禁用系统模型凭据。长期测试需显式追加 `--test-profile <名称>` 才启用该目录和名称专属的凭据域，不回退到日常或其它测试资料。[隔离与命名测试资料](docs/desktop-isolated-profile.md) · [固定数据目录与升级](docs/desktop-persistent-data.md)

备份时保留工作区及配置目录。只复制安装包或 EXE 不会备份笔记。

模型凭据通过 Rust Credential Broker 和系统凭据库管理；选择模块模型只保存引用，不把密钥复制进浏览器配置。Pi 的会话、日志和临时目录按运行实例隔离。[数据与进程架构](docs/architecture.md)

## 架构

```text
Studio Shell（Tauri + React）
  ├─ 浏览器界面 → Rust 浏览器模块 → Windows WebView2 网页视图
  ├─ 笔记、产物、工具 → Rust Host → 本地数据库与文件
  └─ AI 会话 → Rust Host → 内嵌 Pi（JSONL RPC）
```

Rust Host 管理窗口、资料、权限、插件能力与 Pi 生命周期。网页视图通过浏览器模块呈现，Studio 的 Tauri 命令由可信界面调用。[架构文档](docs/architecture.md) · [浏览器引擎边界](docs/adr/0007-browser-engine-boundary.md)

## 本地开发

[Studio SDK](https://github.com/ax2/zicode-studio-sdk) 和[六个独立应用](docs/studio-apps.md)按版本从 GitHub Releases 恢复。可在任一子仓库独立运行 `bun run dev`。桌面构建使用已合入的锁文件。

默认开发分支为 `main`。要复现正式发行，请检出对应 Release 的标签。[开发分支与版本回并](docs/agents/project-management.md#开发分支与版本回并)

使用 Bun、Node.js 22 和 Rust stable，并安装对应平台的 [Tauri 构建依赖](https://v2.tauri.app/start/prerequisites/)。Windows 需要 Visual Studio Build Tools 的「使用 C++ 的桌面开发」组件，详见 [Windows 构建与打包](docs/windows-packaging.md)。

在 Windows 上使用 Git for Windows 从较短的位置（例如 `D:\work`）首次克隆。下面的选项在检出前写入新仓库的本地配置。

```powershell
git clone --config core.longpaths=true https://github.com/ax2/zicode-studio-desktop.git
cd zicode-studio-desktop
bun install --frozen-lockfile
bun run dev
```

普通克隆遇到 `Filename too long` 时，可在一个新目录用上述命令重新克隆。构建和解包也可能受 Windows 路径限制，开发目录仍建议尽量短。已有源码时，可用下面的命令核对另一个目标目录的传统 Windows 路径预算。

```powershell
bun scripts/check-windows-checkout-paths.mjs 'D:\work\zicode-studio-desktop' HEAD
```

命令读取指定提交中的路径。路径均在传统限制内时返回 0，发现达到限制的路径时列出最长的几个并返回 1，目录格式错误或指定提交无法读取时返回 2。冻结夹具的迁移与兼容读回由 [#774](https://github.com/ax2/zicode-studio-desktop/issues/774) 跟踪。

`bun run dev` 准备当前平台的运行时和前端资源。按改动运行本地定向检查。同批改动需要桌面验证时，统一使用 `bun run build:local`，产物位于 `target/debug`。正式 Windows 安装包使用 `bun run build`，NSIS 产物位于 `target/release/bundle/nsis/`。

开发启动会先等待资源生成完成。开发、Vitest 测试和 Windows 打包使用 `bun run build:frontend` 统一生成 React、CSS 和 Chart.js，写入 `public/`。 Git 忽略这些生成文件。Windows 发行工作流使用 Bun `1.3.14`，依赖版本由 `bun.lock` 锁定。只需生成界面资源时可单独运行此命令，无需下载桌面运行时。如提示缺少依赖，先执行 `bun install --frozen-lockfile`。直接运行依赖界面文件的 Rust 集成测试前，也需要生成这些资源。安装版从自身的 `public/` 读取资源。

MSVC 编译、前端资源或生成目录出现错误时，可查阅[本机 Windows 构建说明](docs/windows-packaging.md#本机开发与构建)。

中文界面词条维护在 `public/locales/zh-CN/`。模块专用词条放在对应文件，多个模块使用的标签放在 `shared.js`。日常修改后执行 `node scripts/check-i18n-coverage.mjs`，检查缺失翻译、模块间重名和占位符。Studio 随安装包从本地加载同一份词典。

```text
bun run check
bun run test
bun run check:rust:static
```

### 更新内嵌 Pi

先在 [Pi Releases](https://github.com/earendil-works/pi/releases/latest) 和官方 [SDK registry](https://registry.npmjs.org/@earendil-works/pi-coding-agent/latest) 确认目标稳定版；若当前已是同一稳定版且摘要一致，记录核对结果并复用范围匹配的证据，不重复下载/构建。需要升级时，将 `VERSION` 替换为版本号（不带 `v`）。版本锁记录上游发布的六个目标平台和架构的 SHA-256 摘要；内嵌二进制与扩展 SDK 必须使用同一版本。

```text
bun run update:pi:lock -- VERSION
bun add -d -E @earendil-works/pi-coding-agent@VERSION @earendil-works/pi-tui@VERSION
bun run check:pi-sdk-alignment
bun run typecheck:extensions-source
bun run build:extensions
bun run fetch:pi
```

只在版本变化时用 `bun run smoke:pi-rpc:update` 生成新版本的 [RPC 契约](tests/fixtures/pi-rpc)，与前一版本对照，确认命令、状态字段和事件仍兼容，再运行 `bun run smoke:pi-rpc`。这项测试使用隔离目录，验证二进制版本、命令发现和扩展执行。将需要桌面操作的项目汇总到主会话统一验收；不要为了文档改动启动桌面或重建同版。提交 `scripts/pi-version.json`、`package.json`、`bun.lock` 与新契约；下载的二进制不入库。[维护说明](AGENTS.md#bumping-the-embedded-pi-version)

继续以 Pi 作为 Agent 核心。DSH 等替代方案只在有可复现收益、兼容和迁移证据后另行决策，不随依赖维护自动替换。

### 发布

桌面版独立排期。发布前按[正式源包集成步骤](docs/studio-apps.md#发布与集成)同步六个应用和 SDK 的最新稳定版，复核变更并提交锁文件。正式发布使用 `bun run release VERSION`。发布脚本在干净的发布工作树校验版本并推送标签。[GitHub Actions 发布流程](.github/workflows/release.yml)默认只构建 Windows 安装包。仅在用户明确要求时手动选择 `all`。候选验证和复用遵循[快速迭代与验证规则](docs/agents/project-management.md#快速迭代与验证用户规则2026-11-18)。

## 文档与许可

- [项目文档](docs/index.md) · 产品计划、架构、开发与交付记录。
- [插件平台](docs/plugins/host-api.md) · Host 接口与权限范围。
- [桌面入口](docs/plugins/explorer-folder-entry.md) · Windows 资源管理器与工作区入口。

本项目最初参考 [Picot](https://github.com/shixin-guo/picot) 的 Pi 桌面封装思路，现独立维护。历史 `picot-*` 协议名和存储标识继续用于兼容已有扩展与资料。[MIT License](LICENSE) · [NOTICE](NOTICE) · [第三方声明](THIRD_PARTY_NOTICES.md)
