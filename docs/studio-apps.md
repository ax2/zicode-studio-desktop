# Studio 应用开发与自动升级

浏览器、博客、邮件、备忘、视觉中心和工具中心的应用源码与测试由六个公开仓库分别维护。[Studio SDK](https://github.com/ax2/zicode-studio-sdk) 维护公共接口和组件。桌面仓库跟踪六份应用锁、[SDK 锁](../studio-sdk.lock.json)、[SDK 文件映射](../studio-sdk.files.json)、加载器、平台代码和集成测试。版本历史仍包含迁移时的快照。

## 本地构建

安装 Node 22、Bun、Git 和 curl 后运行 `bun install --frozen-lockfile`。安装钩子和 `bun run build:frontend` 会从固定仓库的 GitHub Release 下载源码，按锁文件校验摘要、应用、SDK、提交、版本和清单。首次安装需要联网。已验证的包按 SHA-256 分别缓存在 `.cache/studio-apps` 和 `.cache/studio-sdk` 中，重复恢复可离线运行。切换分支或直接运行 Cargo 前运行 `bun run apps:restore`，用 `bun run apps:verify` 复核本地文件。

生成目录和指定的原生文件由 Git 忽略。请在子仓库修改应用，避免在生成目录开发。若提示本地冲突，请先保留改动并移入子仓库。缓存损坏时只移走报错摘要对应的文件，再执行恢复。当前应用接口版本为 `1.0.0`，可以独立更新兼容的 SDK 发行版本。

执行 `node --test scripts/studio-sources.test.mjs` 可逐个检查版本、摘要、Git 忽略规则和跟踪路径。应用源码在工作区可见，主仓库的 Git 索引里每个应用均应为 0 个源码文件。修改忽略规则或重新提交应用源码的 PR 也会触发检查。测试根据六份版本锁逐一核对恢复路径，防止新增文件绕过检查。桌面端仍负责系统权限、持久化和适配，具体边界见各应用说明。

## 共享 SDK

`bun run apps:restore` 和 `bun run apps:verify` 均先处理 SDK。单独处理可运行 `bun run sdk:restore` 与 `bun run sdk:verify`。首次离线恢复 SDK 可用 `STUDIO_SDK_ARCHIVE` 指向已下载的 `studio-sdk.json`，仍须与锁中的摘要、提交和接口一致。修改共享模块请在独立 SDK 仓库调试，映射以外的本地适配器在使用方维护。

桌面和六个应用分别运行 [Upgrade Studio SDK](../.github/workflows/studio-sdk.yml)。每六小时检查正式版，或在 main 手动触发。机器人只提交 SDK 锁，检查全部通过才合并。桌面与应用的升级共用串行队列。若主线变化、校验失败或有人要求修改，保留已锁版本。回退时暂停该仓库升级工作流，还原对应 PR，再执行恢复。安装程序的固定副本和有写权限的 Action 由使用方另行审核，常规升级不替换它们。

## 并行开发

每个会话从对应子仓库新建分支，直接在子仓库安装依赖和提交改动。Studio 使用单独的工作目录。多个会话开发同一应用时，再分配不同的 Git 工作树、端口、调试资料目录与 Rust 构建目录。请勿把调试目录链接到桌面生成目录。

| 应用仓库 | 原生调试建议端口 | 内存调试建议端口 |
| --- | --- | --- |
| [Studio SDK](https://github.com/ax2/zicode-studio-sdk) | 无 | 5190 |
| [博客](https://github.com/ax2/zicode-studio-blog) | 5181 | 5191 |
| [邮件](https://github.com/ax2/zicode-studio-mail) | 5182 | 5192 |
| [备忘](https://github.com/ax2/zicode-studio-notes) | 5183 | 5193 |
| [视觉中心](https://github.com/ax2/zicode-studio-visual-assets) | 5184 | 5194 |
| [浏览器](https://github.com/ax2/zicode-studio-browser) | 5185 | 5195 |
| [工具中心](https://github.com/ax2/zicode-tools) | 5186 | 5196 |

在任意独立仓库运行 `bun install --frozen-lockfile` 与 `bun run dev` 即可使用本机内存调试。SDK 提供独立挂载、移动、刷新和销毁示例。六个应用还可运行 `bun run dev:native`。前五个应用需要 Rust 和本机编译工具。端口占用时仅为当前会话换一个空闲端口。提交前运行 `bun run verify`，六个应用还需运行 `bun run test:native` 和 `bun run smoke:native`。

[工具中心](studio-tools.md) 的 `bun run dev:native` 使用 Node WASI 运行固定 Compare 样例，`bun run dev` 使用内存样例。两种调试方式均无需桌面端或 Rust 构建目录。

应用问题在所属仓库记录，用统一的 [Project #4](https://github.com/users/ax2/projects/4) 管理排期与依赖。跨仓协作使用完整的 Issue 链接。涉及 SDK 或平台能力的改动先在 Studio 验证对当前六份锁的兼容性，再发布依赖新能力的应用。

## 发布与集成

在子仓库完成测试并推送与 package.json 版本相同的稳定标签。发布后，[Studio app upgrades](../.github/workflows/studio-app-upgrades.yml) 每六小时检查六个仓库，也可选择 main 手动运行全部或单个应用。每个有更新的应用独立创建一个 PR，只修改对应的一份锁。写入任务只运行主分支脚本，禁用依赖安装钩子。

机器人仅为本仓库、指定提交和两条已知工作流批准运行。只读任务从锁文件恢复应用，运行六个应用的回归、翻译、类型、快照与 Windows 检查。原生模块变更会追加对应 Rust 测试。两条工作流和其余检查全部成功，主分支没有推进且 PR 内容仍与提议一致时，按提交 SHA 合并。失败、超时、冲突或要求修改时保留该应用的 PR，继续检查其余应用，整轮汇总失败项。关闭 PR 表示拒绝当前基线上的这次提议。

同一轮依次处理各应用。每次合并后复核本次合并的父提交和完整文件树，再以新提交为基线处理下一个应用。如果期间有其他提交进入主分支，停止沿用旧基线，下一轮用最新主分支复查。

桌面候选和正式版使用各自提交中已锁定的版本。子仓库的工作分支、未发布的主分支、待合并的升级 PR 均不会改变已冻结的构建。

本地手动检查用 `bun run apps:check browser`，更新用 `bun run apps:update browser`，其他名称为 blog、mail、notes、tools、visual-assets。回退时 revert 升级 PR 后运行恢复。桌面安装包包含已验证版本，用户运行时不需要从 GitHub 获取应用。
