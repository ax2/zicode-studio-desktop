# Windows 打包

对外发布前请先[选择正式版或开发版](windows-development.md)。开发版从桌面 `stable` 分支运行 [Windows development release](https://github.com/ax2/zicode-studio-desktop/actions/workflows/development.yml)。下文的候选构建、回执与复用流程用于正式版验收。

## 本机开发与构建

使用锁定的前端依赖。`bun run build:frontend` 统一生成 React、CSS 和 Chart.js 资源。
`bun run dev` 等待生成任务完成再启动开发窗口，Windows 安装包也使用这一生成入口。
Windows 发布工作流使用 Bun `1.3.14`，依赖版本由 `bun.lock` 锁定。

## WinGet 正式版分发

包 ID 为 `ZiCode.Studio`。只提交已公开且为 Latest 的正式版，复用同一个 x64 用户级 NSIS 安装包、安装目录与卸载项。开发版与正式版共用程序和资料，使用 Dev 的用户应避免通过 WinGet 切换通道。切换前请备份资料并从托盘退出程序。

1. [正式版工作流](../.github/workflows/release.yml)在 `publish-release` 成功后调用 [WinGet 工作流](../.github/workflows/winget.yml)。候选包、草稿和开发版不会触发提交。
2. 在 GitHub 托管 Windows 环境为当前和上一个正式版生成清单。入库前，使用 `winget validate` 和 `winget download --manifest` 校验清单、下载并复核哈希，按清单参数调用 NSIS 实测安装及升级，通过 WinGet 卸载。测试核对程序、卸载登记、启动窗口和资料保留。旧安装包仅登记了交互卸载命令，测试机需要确认卸载窗口。新版还登记 `QuietUninstallString`。禁止在日常电脑运行这个实装脚本。
3. 独立提交任务从同一版本重新生成清单，与 Windows 测试过的摘要核对后，向 `ax2/winget-pkgs` 的专用分支写入单个版本的清单，向 `microsoft/winget-pkgs:master` 创建 PR。遇到版本漂移、冲突或已关闭的提交，先检查现有 PR，禁止覆盖分支或替换已发布附件。微软审核和公共源同步独立进行。

### 凭据、补交与核对

在桌面仓 Actions Secrets 配置 `WINGET_TOKEN`。按[微软的令牌说明](https://github.com/microsoft/winget-create/blob/main/doc/token.md)使用受控账号的经典 PAT，仅授予 `public_repo`，账号须能推送上述 fork 和向微软开 PR。不要上传日常登录令牌、把凭据写入仓库或传到安装任务。

未配置时运行结果摘要会标出未提交，并提供使用已登录 GitHub CLI 的本地补交命令。配置后也可在主仓 `main` 手动运行 WinGet 工作流，填写当前 `vX.Y.Z` 并勾选 `submit`。默认只验证。补交无需重新发布桌面版。

### 微软收录后的公共源验收

确认微软 PR 合并且公共源已同步后，在主仓 `main` 运行同一个 WinGet 工作流，填写当前 `vX.Y.Z` 并勾选 `catalog`。此模式禁止提交。它会按包 ID 从公共源执行 `winget install`、`upgrade` 和 `uninstall`，只用前一版的正式附件建立旧版安装基线。初次收录前，单靠本地清单验证不能证明公共源可用。也可在干净的 Windows 环境执行以下命令核对。

```powershell
winget source update --name winget
winget show --id ZiCode.Studio --exact --source winget
winget install --id ZiCode.Studio --exact --source winget
# 已安装旧正式版且源中已有更新时
winget upgrade --id ZiCode.Studio --exact --source winget
winget uninstall --id ZiCode.Studio --exact
```

```powershell
bun install --frozen-lockfile
bun run build:frontend
bun run check:rust:static
```

本机静态检查通过严格 Clippy 完成所有 Rust 目标的类型检查，并提示格式差异。
完整检查 `bun run check:rust` 依次执行 Cargo check、测试、严格 Clippy 和格式提示。

源码模式提示找不到前端资源时，在当前工作树重新生成后启动应用。安装版从自身安装目录读取 `public/`。
若安装版报告资源缺失，使用对应版本的已验证安装器修复安装。

在 Windows 上运行 `bun run vitest run scripts/windows-installed-frontend.test.js` 可用临时目录和回环服务复验安装资源检查器。
检查器逐项核对安装目录中的入口、浏览器、插件外壳、邮箱、博客、笔记、工具中心、样式和供应方资源。
出现 `Installed frontend file is missing` 或 `Installed frontend file is empty` 时，按错误中的相对路径检查安装目录下的 `public/`。
真实安装验收还要核对 Host 响应类型、SHA-256 和 WebView 页面，回执中的 `startup.frontendAssetHashes` 记录各文件摘要。

若 MSVC 编译依赖时报告 `D8050`，检查当前 PowerShell 是否加载了 Visual Studio 的 x64
开发环境，并检查 `TEMP`、`TMP` 是否指向较短、可写的本机目录。若 Rust 构建脚本在
`extensions/dist` 或 `src-tauri/gen/schemas` 写入时报错误 5，可在可写的较短目录新建
隔离工作树。相同工具链和目标平台可通过 `CARGO_TARGET_DIR` 复用现有构建缓存。

## 候选构建与回执核对

完整 Windows 候选按验收批次手动触发一次。工作流按选定提交构建一个 NSIS 安装包，并单独上传小型 `receipt.json`，便于先确认批次。日常改动和短检查继续复用本机缓存。[Windows candidate](../.github/workflows/windows-candidate.yml)

计划启动候选前，如果 `main` 尚未保存当前锁文件对应的 Windows 运行时缓存，可从 `main` 手动运行 [Developer platform](../.github/workflows/developer-platform.yml)，选择 `platform=windows` 和 `warm_windows_runtime_cache_only=true`。这个模式只填充共享下载缓存，不编译、不跑平台测试；候选和发布仍各自按锁校验运行时摘要。

下载同一次作业的回执和安装包后，在该批次的源码提交上执行以下命令。安装包和回执可以存放在不同目录。

```powershell
$commit = (git rev-parse --verify HEAD).Trim()
$version = (Get-Content -Raw src-tauri/tauri.conf.json | ConvertFrom-Json).version
pwsh -NoProfile -File scripts/verify-windows-candidate-notes.ps1 -VerifyInstaller `
  -InstallerReceipt '.\receipt\receipt.json' -SourceCommit $commit -Version $version `
  -Installer ".\candidate\ZiCode Studio Desktop_${version}_x64-setup.exe"
```

脚本核对提交、版本、架构、文件名、大小和 SHA-256，仅输出验证结果。核对成功后，再使用独立资料验收候选。

## 1. 安装内容

```text
ZiCodeStudioDesktop\
├── zicode-studio-desktop.exe
├── zicode_studio_shell.dll  (Windows Explorer 多选 COM 入口；实际资源位置按安装包布局)
├── pi\
│   └── pi.exe
├── extensions\
├── public\
├── portable-git\
│   ├── bin\bash.exe
│   ├── cmd\git.exe
│   └── usr\
├── NOTICE
├── LICENSE
└── THIRD_PARTY_NOTICES.md
```

## 2. Portable Git

- 版本和 SHA-256 固定在仓库配置中。
- 构建脚本只从 Git for Windows 官方 Release 下载。
- 校验失败立即终止构建。
- 下载有超时与大小上限，先写 `.part`，完整接收后才进入缓存；失败清理临时文件。
- Rust 启动进程时优先使用内置路径，不读取用户 PATH 中的 Git/Bash。
- 安装包保留上游许可证。

## 3. WebView2

构建脚本下载并校验固定 SHA-256 的微软 Evergreen Standalone Installer，将其
作为 NSIS 资源写入安装包。Tauri 自身设为 `skip`，由
`windows/hooks.nsh` 在目标机没有 WebView2 时静默安装，因此安装阶段不依赖网络，
构建阶段也不依赖微软的动态跳转地址。
下载同样经过有时限的临时文件写入，最终缓存仍须通过锁定 SHA-256 校验。

## 4. 控制台窗口

发布构建使用 Windows GUI subsystem。所有 `Command` 子进程必须统一设置 `CREATE_NO_WINDOW`，包括：

- `pi.exe`
- `git.exe`
- `bash.exe`
- `cmd.exe`
- 诊断命令
- 包管理器

任何新增子进程调用必须经过公共 Windows Command 配置函数和自动化检查。

## 5. Release

推送 `v*` tag 后：

1. 安装锁定 Bun 和 Rust。
2. 安装前端依赖。
3. 下载并校验 Pi Runtime。
4. 下载并校验 Portable Git。
5. 构建扩展。
6. 运行测试和 Rust 检查。
7. 构建 NSIS EXE。
8. 验证新版安装、运行中保护和安装后的启动，核对安装包清单与摘要。跨版本升级仅在明确要求的专项验收中运行。
9. 通过验收后创建 GitHub Release，写入对应标签的发行说明。

对照 Windows Rust 检查耗时时，在 [Desktop release](../.github/workflows/release.yml) 手动选择
`platform=windows`、`publish=false`。两组使用同一工作流版本、冻结 tag 和候选批准回执，并记录
工具链与缓存命中。基准组保持 `windows_rust_without_check=false`；试验组设为 `true`，
只省略单独的 `cargo check --all-targets`，仍运行完整 `cargo test`、全目标严格 Clippy、
真实 Pi Host 插件调用和本版安装验收。分别比较 `Check Rust on Windows` 步骤及整个验证作业耗时。

正式分发还需要 Windows Authenticode 代码签名，以减少 SmartScreen 警告。
仓库已公开，安装包可从 GitHub Releases 下载。当前尚未启用 Tauri 自动更新
签名产物，新版本需要手动安装。

2026-10-14：Windows 构建脚本在同一 Cargo target 中生成 Studio 自有多选 Shell DLL，并通过 `tauri.shell.windows.conf.json` 纳入 NSIS 资源。可选的当前用户 Explorer 菜单仍由用户在应用中安装；NSIS 预卸载钩子仅调用专用的当前安装路径清理入口，保留指向其他 Studio 安装位置的菜单。隔离注册表与 CLI 专项已验证精确清理，**尚未生成或卸载新的 NSIS 包**；安装目录中的 DLL 位置、真实卸载和升级后菜单保留行为仍需实包验收。
