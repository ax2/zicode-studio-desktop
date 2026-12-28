# Windows 正式版与开发版

| 项目 | 正式版 | 开发版 |
| --- | --- | --- |
| 适用场景 | 日常工作 | 试用子仓主干，验证跨仓集成 |
| 桌面基线 | 已审核的正式发行提交 | 经检查、主动推进的 `stable` 分支 |
| SDK 和六个应用 | 每个仓库最新稳定 Release 的已验证源包 | 各仓库 `main` 在本次构建时冻结的提交 |
| 工作流 | [正式发布](../.github/workflows/release.yml) | [开发版发布](../.github/workflows/development.yml) |
| 标签和下载 | `vX.Y.Z` · [正式版 Latest](https://github.com/ax2/zicode-studio-desktop/releases/latest) | `dev-X.Y.Z.N` · [开发版预发布](https://github.com/ax2/zicode-studio-desktop/releases?q=dev-) |
| Windows 程序 | ZiCode Studio Desktop | ZiCode Studio Dev |

## 安装与设置

下载对应的 x64 安装包。两个程序可同时安装，请使用不同目录。新版安装器发现目标目录含有另一通道的程序会停止。旧版安装器没有这项保护，请保留各自的默认目录。

在「设置 → 软件更新」可以查看当前通道，手动检查、接收提醒或选择退出时更新。新 Windows 客户端只接受本通道更高版本的匹配安装包，旧测试版偏好不会切换通道。GitHub 提供的下载地址、大小、摘要与本地文件必须一致。开发版只发布预发布条目，不上传正式更新清单。

开发版默认将资料写到 `%LOCALAPPDATA%\zicode-studio-dev\profile`，使用独立的窗口身份、WebView、设置、数据库及凭据命名空间。要把资料放在 D 盘，可以在启动开发版前为该进程指定绝对路径，例如在 PowerShell 中运行以下命令。

```powershell
$env:ZICODE_STUDIO_DEV_HOME = 'D:\work\studio\.state'
& "$env:LOCALAPPDATA\ZiCode Studio Dev\zicode-studio-dev.exe"
```

此时实际资料目录为 `D:\work\studio\.state\zicode-studio-dev\profile`。保持路径固定，切换路径不会搬运数据。卸载应用后会保留资料。首次使用请直接进入[设置 → 模型](studio-models.md)配置服务，无需先打开对话。开发版不会导入正式版账号、模型密钥或对话记录，也不接管正式版的开机启动、资源管理器集成和自动化后台任务。选择同一工作目录仍会读写同一批用户文件，试验时建议使用副本。

## 发布开发版

1. 桌面变更先通过 `main` 的 PR 检查。查看待推进提交与现有 `stable` 的差异，选择通过验证的完整提交 SHA。仅在需要更新桌面基线时向前推进 `stable`，不要强推或把子仓开发源码并入桌面。
2. 在 [Windows development release](https://github.com/ax2/zicode-studio-desktop/actions/workflows/development.yml) 选择 `stable` 并运行。只更新子应用时可直接重复此步。等价的命令如下。

```powershell
git fetch origin
git push origin <已检查的桌面提交SHA>:refs/heads/stable
gh workflow run development.yml --repo ax2/zicode-studio-desktop --ref stable
```

3. 云端只读任务按指定提交读取桌面，再逐仓读取 SDK、博客、浏览器、邮件、备忘、工具中心、视觉中心的 `main`。只接受约定的文件和兼容接口，检查独立与内嵌入口。所有临时锁和配置只写到一次性工作区。桌面和子仓均不提交版本修改。
4. 在同一份快照上执行 UI 契约、构建、类型、代码、前端、运行时和安装器检查。托管 Windows 主机验证跨通道目录冲突、安装注册、已安装的模型服务与模拟对话、窗口启动、资料隔离和卸载。测试不连接付费模型。
5. 全部通过后，单独的发布任务检出同一桌面提交，不执行子仓代码。它验证清单、安装包摘要和目标分支，先上传草稿，再核对资产并公开为预发布。最后核对标签和正式版 Latest。附件包括 EXE、`studio-development.json`、`SHA256SUMS.txt`。

版本为桌面基线的下一补丁号加 `-dev.N`。例如基线 `0.8.26` 的首次构建为 `0.8.27-dev.1`。序号采用 `(工作流运行号 - 1) × 10 + 尝试次数`，同一轮最多 10 次，序号上限 65535。失败后应重跑整个流程，重新冻结并验证所有输入。不能复用其他轮次的安装包或覆盖已有标签。发布中断留下的草稿需核对运行记录后单独处理。

## 本地核对与正式发布

在桌面目录运行 `node scripts/studio-development.mjs preview D:/work/studio` 可只读检查七个本地仓库中已抓取的 `origin/main`。命令输出提交和源包摘要，不读未提交修改、不切换分支、不改正式版锁。可与发布附件对照。

正式版仍按[分仓构建与发布](studio-apps.md)和[更新说明](AUTO_UPDATER.md)执行。发布前核对每个仓库的最新稳定 Release、锁文件和 Windows 候选包证据。开发版通过检查不会把主干快照提升为稳定源包，也不能代替正式版验收。
