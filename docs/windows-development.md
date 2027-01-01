# Windows 正式版与开发版

| 项目 | 正式版 | 开发版 |
| --- | --- | --- |
| 适用场景 | 日常工作 | 试用子仓主干，验证跨仓集成 |
| 桌面基线 | 已审核的正式发行提交 | 经检查、主动推进的 `stable` 分支 |
| SDK 和六个应用 | 每个仓库最新稳定 Release 的已验证源包 | 各仓库 `main` 在本次构建时冻结的提交 |
| 工作流 | [正式发布](../.github/workflows/release.yml) | [开发版发布](../.github/workflows/development.yml) |
| 标签和下载 | `vX.Y.Z` · [正式版 Latest](https://github.com/ax2/zicode-studio-desktop/releases/latest) | `dev-X.Y.Z.N` · [开发版预发布](https://github.com/ax2/zicode-studio-desktop/releases?q=dev-) |
| Windows 程序 | ZiCode Studio Desktop | ZiCode Studio Desktop |

## 安装与切换

两个通道安装同一个程序。安装开发版将原位替换正式版，切回正式版也会替换当前程序。安装前备份重要资料，退出 Studio（包括托盘），再运行目标版本的 x64 安装包。开发版使用与正式版相同的文件名格式，例如 `ZiCode.Studio.Desktop_0.8.27-dev.31_x64-setup.exe`。

- 默认安装目录为 `%LOCALAPPDATA%\ZiCode Studio Desktop`。已有自选目录时沿用原位置，两个通道使用同一主程序、快捷方式、卸载登记和系统集成。
- [数据和配置](desktop-persistent-data.md)直接沿用正式版，包括已选的资料目录、凭据授权、模型、会话和更新偏好。升级不会复制或合并两套资料。开发版的更改和删除会影响日常数据。切回正式版前核对数据格式兼容性，必要时从备份恢复。
- 首批独立安装的 ZiCode Studio Dev 仍在旧目录。请勿把新安装包放进旧版独立程序目录，也不要依赖旧版独立更新器完成切换。先核对旧版独有的资料，按需导出。新程序不读取旧开发版的独立路径覆盖或资料开关。显式测试参数仍可用于隔离验收。
- 在「设置 → 软件更新」查看通道。自动更新限于本通道的更高版本。手动切换请下载目标通道的完整安装包。开发版发布不会改变正式版 Latest。

### 安装诊断

| 退出码 | 处理方法 |
| --- | --- |
| 42 | 完全退出 Studio，包括托盘和其他窗口。 |
| 43 | 核对旧版独立 Dev 或 MSI 安装，避免混用安装目录。 |
| 44 | 确认目录可写，主程序和 `uninstall.exe` 未被占用且未设为只读。退出占用程序后再试。 |
| 45 | 安装文件或卸载登记不完整。使用完整安装包在原目录重新安装并核对 Windows「已安装的应用」。 |

## 发布开发版

1. 桌面变更先通过 `main` 的 PR 检查。查看待推进提交与现有 `stable` 的差异，选择通过验证的完整提交 SHA。仅在需要更新桌面基线时向前推进 `stable`，不要强推或把子仓开发源码并入桌面。
2. **先给七个子仓打 Dev 专用标签。** 每次构建（包括仅更新子应用和重试）由主会话按下文公式核对预期版本，在 SDK、博客、浏览器、邮件、备忘、工具中心、视觉中心各仓远端 `main` 的最新提交上创建并推送同名附注标签 `studio-dev-X.Y.Z.N`。例如桌面版本 `0.8.27-dev.51` 对应 `studio-dev-0.8.27.51`，附注写明「用于 ZiCode Studio Desktop 0.8.27-dev.51 开发版发布」。逐仓核对远端标签指向的提交，全部一致才能启动构建。禁止移动、覆盖或复用旧标签。子仓不创建正式 Release，不使用 `v*` 标签。
3. 在 [Windows development release](https://github.com/ax2/zicode-studio-desktop/actions/workflows/development.yml) 选择 `stable` 并运行。以下命令只涉及桌面仓，运行工作流前必须完成第 2 步。

```powershell
git fetch origin
git push origin <已检查的桌面提交SHA>:refs/heads/stable
# 先完成七个子仓的 Dev 标签推送和核对
gh workflow run development.yml --repo ax2/zicode-studio-desktop --ref stable
```

4. 云端只读任务按指定提交读取桌面，再逐仓冻结 `main`。主会话在打包前核对实际版本号和冻结日志中的七个提交 SHA，必须分别匹配本轮标签和标签指向的提交。若有偏差，立即取消构建，用新编号重新打标。只接受约定的文件和兼容接口，检查独立与内嵌入口。所有临时锁和配置只写到一次性工作区。桌面和子仓均不提交版本修改。
5. 在同一份快照上执行 UI 契约、构建、类型、代码、前端、运行时和安装器检查。托管 Windows 主机验证目录冲突、文件锁、默认和自选路径、快捷方式、升级、模型与模拟对话、启动和卸载。核对安装后的六个应用与构建产物的摘要，使用一次性的合成资料测试默认资料选择、原位升级和显式隔离，测试不连接付费模型。
6. 全部通过后，单独的发布任务检出同一桌面提交，不执行子仓代码。它验证清单、安装包摘要和目标分支，先上传草稿，再核对资产并公开为预发布。最后核对标签和正式版 Latest。附件包括 EXE、`studio-development.json`、`SHA256SUMS.txt`。

版本为桌面基线的下一补丁号加 `-dev.N`。例如基线 `0.8.26` 的首次构建为 `0.8.27-dev.1`。序号采用 `(工作流运行号 - 1) × 10 + 尝试次数`，同一轮最多 10 次，序号上限 65535。失败后应重跑整个流程，重新冻结并验证所有输入。不能复用其他轮次的安装包或覆盖已有标签。发布中断留下的草稿需核对运行记录后单独处理。

## 本地核对与正式发布

在桌面目录运行 `node scripts/studio-development.mjs preview D:/work/studio` 可只读检查七个本地仓库中已抓取的 `origin/main`。命令输出提交和源包摘要，不读未提交修改、不切换分支、不改正式版锁。可与发布附件对照。

正式版仍按[分仓构建与发布](studio-apps.md)和[更新说明](AUTO_UPDATER.md)执行。发布前核对每个仓库的最新稳定 Release、锁文件和 Windows 候选包证据。开发版通过检查不会把主干快照提升为稳定源包，也不能代替正式版验收。
