# 软件更新

在 Windows x64 上打开「设置 → 软件更新」，查看 Studio、内嵌 Pi 版本和更新选项。支持双通道的版本还会显示当前通道。

展开「内置应用与 SDK」即可离线查看随本次构建打包的六个应用、SDK 版本和源码提交。点击提交编号会打开 GitHub。选择「复制版本清单」可以取得七行仓库名、版本和完整提交编号，不含账号、路径和凭据。剪贴板不可用时可在文本框中手动复制。

- **正式版**检查公开的稳定发行。可从[正式版下载页](https://github.com/ax2/zicode-studio-desktop/releases/latest)获取完整安装包。
- **开发版**只检查标签为 `dev-X.Y.Z.N` 的公开预发布。手动[切换版本](windows-development.md)将原位替换桌面程序，沿用已选资料、更新偏好及配置。

安装目录和更新通道由安装包决定。旧版的测试更新偏好不会切换这两个 Windows 通道。

## 当前可用入口

在「设置 → 软件更新 → 自动更新」选择手动检查、发现新版本时提醒，或自动下载并在退出时安装当前通道的更新。默认在启动时和每半小时检查一次，从托盘恢复窗口或重新聚焦时会补做过期检查。手动模式仅在点「立即检查」时检查。自动下载期间可以继续工作。下次从托盘选择「退出」时可确认安装，安装后程序保持关闭，下次启动时显示结果。也可以在设置里选择「安装并退出」并在更新后重启。当前资料目录会记住选择。展开「发行说明」可阅读 Markdown 标题、列表和网页链接。

1. 点「立即检查」。有新版本时，查看目标版本和发行说明，可再次点「立即检查」刷新版本，或点「下载更新」。只有当前通道更高版本且安装包元数据校验通过时才能下载。下载期间可以取消，失败后可重试。
2. 等待显示「安装包已校验」，保存正在编辑的内容，再点「安装并退出」。安装结果在下次打开 Studio 的更新设置时显示。
3. 如果仍使用 v0.5.3 等缺少此入口的版本，从[最新稳定发行](https://github.com/ax2/zicode-studio-desktop/releases/latest)下载 Windows x64 安装包，保存工作并从托盘退出，再覆盖安装。保留原安装位置和资料目录。[资料保留说明](desktop-persistent-data.md)

两个通道都从公开发行记录读取版本、安装包和 SHA-256。校验还会核对仓库、标签、文件名、大小和下载地址。两个通道使用相同的程序名和卸载登记。开发版保留正式版的 Latest 指向。

检查更新时按页读取 GitHub 发行目录，接受 gzip 或未压缩的 JSON。每页的传输内容和解压结果各自最多 8 MiB。连接中断、编码异常或超限时，检查会结束并允许重试。安装包下载使用独立请求，保持原始字节和 SHA-256 校验。

## 默认构建与发布范围

默认**只构建和发布 Windows x64**，先验证 Windows 更新路径。macOS 和 Linux 仅在用户明确要求时构建，不因其他平台未验收而阻挡 Windows 手动升级交付。

`.github/workflows/release.yml` 的标签触发和手动触发均默认选择 `windows`；`platform: all` 是显式请求，保留的 `macos-intel` 也是特定修复选项。发布资产清单按实际选定平台核对，不再默认要求五个跨平台安装包或三个平台更新清单全部通过。

从 GitHub Actions 手动运行时选择 main 并填写已有版本标签。默认仅构建并验证 Windows 候选，勾选 publish 后才会在安装器验收通过后公开发布。手动运行使用所选主分支提交中的发布器和校验程序，版本标签提供应用代码、该版本的说明与 Issue 快照。Windows 构建还需要标签内的安装器配置和候选导出脚本。缺少这些输入时会在构建前停止。

## 将来启用签名更新的条件

若将来发行 Tauri 签名更新清单，还需要完成以下工作。

1. 核对实际使用的签名配置和公钥，私钥与口令仅由批准的凭据存储提供。2026-08-12 的历史记录说明本机曾生成密钥并配置公钥，不证明当前 Actions secrets 已配置或签名链已验收；历史提交保留供追溯。
2. 启用前先扩展发行资产清单和签名验证，再将 `bundle.createUpdaterArtifacts` 改为 `true`。现有 `prepare-release` 会拒绝在安装包清单尚未扩展时打开该开关。
3. 使用受控的 Actions secrets `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，核对实际产出的签名、安装包和 `latest.json`。不得把密钥或口令提交到 Git、文档、安装包或日志。
4. 验证 Windows 公开发行资产和清单可匿名获取，版本、目标平台、摘要与签名一致。其它平台只在明确纳入后验证；多平台发布时需正确合并清单，不能相互覆盖。
5. 在隔离资料中验证旧版到新版的下载、校验、安装、重启、取消/失败恢复和固定资料保留。复用适用于具体改动的已有收据；不安排主会话例行发版后复验。

前端检查会清除旧的可安装版本和发行说明；失败不显示“已是最新”，禁用自动更新或切换渠道后的旧响应不得恢复旧安装入口。这些前端防护不替代 Rust/Tauri 签名和实际安装链路验证。

## Release tag

经版本计划授权后，由发布负责人使用现有入口，`VERSION` 替换为实际版本号：

```text
bun run release VERSION
```

脚本同步应用版本并创建、推送对应 `v` 标签。Desktop release workflow 核对源码和全部版本来源，默认只构建 Windows。标签推送会先验证实际安装包并核对完整附件，在同一次工作流中公开发行及对应 Issues。手动选择仅构建时，安装包只保存在 Actions artifacts，不创建 GitHub Release。具体责任与快速迭代规则见[项目执行规则](agents/project-management.md)。

正式发行直接创建公开页面（不创建 Draft）；附件传输期间页面显示「安装包正在上传」，不会将稳定更新入口 `/releases/latest` 切向未完整校验的版本。所有附件的远端 SHA-256 和大小都匹配后才结束上传，并按版本提升稳定版。失败时重跑原 Actions run 的失败发布 job，保留原 Release ID、已校验的同名文件及原说明；不覆盖手工发行、其他 run 的发行或不同摘要的附件。此流程要求仓库允许公开发行后追加附件，不适用于强制 immutable releases 的仓库。

发版前，本地脚本要求 `origin` 与 `scripts/release-repository.json` 一致；CI 要求 `GITHUB_REPOSITORY` 与该配置一致。`upstream` 仅用于跟踪上游，不是发布目标。不提前手工创建公开 Release。

## Windows 发布测试范围预览

[#1065](https://github.com/ax2/zicode-studio-desktop/issues/1065) 的只读规划器接受两个已存在于本地 Git 对象库的完整提交 SHA。由调用方确认上一公开版本的 Release 标签并解析到提交（不是 tag 对象），以及本次冻结候选的精确提交。不确定基线时省略 `--baseline`；`--full` 可手动扩大测试范围。

```powershell
bun scripts/windows-release-test-plan.mjs --baseline $publicReleaseSha --candidate $frozenCandidateSha
```

标准输出为版本化 JSON，记录提交、变更路径及状态、覆盖到的模块、范围原因和固定测试 ID。规划器直接比较两棵源码树，重命名按删除和新增处理。首批仅映射博客前端和工作区实现；共享代码、依赖、构建、未知路径、缺少测试文件或无法读取的差异均回退全量。

| 测试 ID | 对应验证 |
| --- | --- |
| `release.full` | 现有正式 Windows 全量验证 |
| `blog.frontend` | `frontend/src/features/blog/` 的 `Blog.test.tsx`、`LocalSiteBuild.test.tsx` 和 `article.test.ts` |
| `blog.rust` | 桌面二进制测试中的 `blog_workspace::` 测试组 |
| `blog.windows-astro-publication` | `blog_workspace::astro_build::tests::real_verified_windows_astro_build_and_local_publication`，需要已固定版本的离线 Astro 工具链与普通 Windows 账号 |

正式发布在固定候选提交并核对版本后，将观察结果写到 `prepare-release` 的作业摘要。上一版按小于目标版本的最高稳定版本选择，只接受匿名可读的 GitHub Release、已完成的发布记录和带 SHA-256 的 Windows x64 安装包元数据。观察步骤只拉取该标签的源码，不下载安装包，并核对标签对象、发布记录中的提交和源码版本。元数据不完整、标签不符或网络出错时，摘要记录原因并保留全量范围。

预览不执行测试、不提供通过回执。候选和正式发布沿用现有门槛，常规发布仍验收本版 Windows 安装和启动，不回放旧版升级。

### 非发布定向试验

在 Desktop release 手动选择 `platform=windows`、`publish=false`、`windows_targeted_tests=true` 和冻结候选标签。该试验与 `windows_rust_without_check` 分开运行。验证工具从工作流提交固定，在 Windows 构建作业重新核验公开基线和冻结候选。只有全部固定测试实际通过才替换前端全量测试和 Rust 全量检查；打包与 i18n 守卫、真实 Pi 插件调用、安装启动、来源证明和产物核验仍执行。

可用的离线 Astro 工具链由运行环境预置；Actions 仓库变量 `ZICODE_BLOG_OWNED_ASTRO_TOOLCHAIN` 仅提供该目录在 runner 上的绝对路径，不提供文件。无法分类、不能核对公开基线或缺少工具链时，保留全量门槛并记录原因。任何已启动的定向测试失败（含未产生有效测试结果）都会使试验失败。Actions artifact `windows-release-test-trial-<tag>` 保留 `windows-release-test-trial.json`，包含冻结提交、基线、完整计划与摘要、结果和耗时；执行全量回退时还包含带同一提交和计划摘要的 `windows-release-full-fallback.json`，记录两项全量门槛结果和从定向决策至回退完成的耗时。

在已有工具链的 Windows 机器上可以复用试验入口而不走 Actions：设置 `GITHUB_REPOSITORY=ax2/zicode-studio-desktop`、`RELEASE_TAG`（含 `v`）、`RELEASE_SHA`、`APP_VERSION`（不含 `v`）和工具链路径；从干净冻结候选运行 `node <固定验证源码目录>/scripts/run-windows-release-test-trial.mjs --receipt <checkout 外的绝对路径>`。退出码 `0` 为定向实际通过，`1` 为失败，`2` 为需要全量；本地入口不会代为运行全量。

### 独立执行定向测试

在已准备 Bun、前端依赖、Windows Rust 工具链及共享 Cargo 缓存的干净 Windows x64 候选 checkout 根目录执行。`ZICODE_BLOG_OWNED_ASTRO_TOOLCHAIN` 指向已有的固定版本离线 Astro 工具链，并使用普通 Windows 账号。基线和候选 SHA 由调用方独立核实；`$planFile` 和 `$receiptFile` 应位于 checkout 外。

```powershell
node scripts/windows-release-test-plan.mjs --baseline $publicReleaseSha --candidate $frozenCandidateSha > $planFile
node scripts/run-windows-release-tests.mjs --baseline $publicReleaseSha --candidate $frozenCandidateSha --platform windows-x64 --plan $planFile > $receiptFile
```

执行器重算并核对计划，仅按固定 ID 启动命令，从标准错误输出测试日志，从标准输出生成 JSON 回执。回执包含源码 SHA、预期和实际平台、核对过的计划及其 SHA-256、每项结果与耗时。只有三个固定测试组都实际通过才退出 0；不可执行、未覆盖或失败时退出 1 并建议全量。独立回执不用于当前正式发布放行。

## 相关文件

| 文件 | 职责 |
|---|---|
| `src-tauri/tauri.conf.json` | 产品标识、自动更新开关、地址及公钥 |
| `src-tauri/src/desktop_updates.rs` | 原生更新检查、安装及重启桥接 |
| `frontend/src/features/settings/UpdatesTab.tsx` | 已安装版本和手动稳定发行入口 |
| `frontend/src/features/settings/updaterStore.ts` | 更新状态、过期请求和安装互斥 |
| `.github/workflows/release.yml` | 默认 Windows 的构建、实物验证与发行流程 |
| `scripts/release.sh` | 版本号、提交和标签管理 |
