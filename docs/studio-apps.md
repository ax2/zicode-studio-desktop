# Studio 应用开发与自动升级

浏览器、博客、邮件、备忘和视觉中心的源码与测试由五个公开仓库分别维护。桌面仓库跟踪五份 studio-*.lock.json、SDK、加载器、平台代码和集成测试。版本历史仍包含迁移时的快照。

## 本地构建

安装 Node、Bun 和 curl 后运行 `bun install --frozen-lockfile`。安装钩子和 `bun run build:frontend` 会从固定仓库的 GitHub Release 下载源码，按锁文件校验摘要、应用、SDK、提交、版本和清单。首次安装需要联网。已验证的包按 SHA-256 缓存在 .cache/studio-apps 中，重复恢复可离线运行。切换分支或直接运行 Cargo 前运行 `bun run apps:restore`，用 `bun run apps:verify` 复核本地文件。

生成目录和指定的原生文件由 Git 忽略。请在子仓库修改应用，避免在生成目录开发。若提示本地冲突，请先保留改动并移入子仓库。缓存损坏时只移走报错摘要对应的文件，再执行恢复。当前 SDK 为 1.0.0。

## 发布与集成

在子仓库完成测试并推送与 package.json 版本相同的稳定标签。发布后，[Studio app upgrades](../.github/workflows/studio-app-upgrades.yml) 每六小时检查五个仓库，也可选择 main 手动运行全部或单个应用。多个变更会合成一个只修改版本锁的 PR。写入任务只运行主分支脚本，禁用依赖安装钩子。

机器人仅为本仓库、指定提交和两条已知工作流批准运行。只读任务从锁文件恢复应用，运行五个应用的回归、翻译、类型、快照与 Windows 检查。原生模块变更会追加对应 Rust 测试。两条工作流和其余检查全部成功，主分支没有推进且 PR 内容仍与提议一致时，按提交 SHA 合并。失败、超时、冲突或要求修改时保留 PR。关闭 PR 表示拒绝这一组升级。下一轮基于最新主分支重新检查。

本地手动检查用 `bun run apps:check browser`，更新用 `bun run apps:update browser`，其他名称为 blog、mail、notes、visual-assets。回退时 revert 升级 PR 后运行恢复。桌面安装包包含已验证版本，用户运行时不需要从 GitHub 获取应用。
