# 视觉创作中心的独立开发与集成

[ax2/zicode-studio-visual-assets](https://github.com/ax2/zicode-studio-visual-assets) 维护 com.zicode.visual-assets 的源码。桌面端随仓库保存完整快照，构建时无需访问子仓库。

## 开发

在独立仓库运行 `bun install --frozen-lockfile`，用 `bun run dev` 启动内存模式或 `bun run dev:native` 启动 Rust 和 SQLite 模式。开发环境只处理本地缩略预览，创作方案离线预览，不上传文件或调用真实模型。桌面端负责真实文件、凭据、生成、备份、导出和插件生命周期。

应用前端位于 frontend/src/features/visualAssets。随版本更新的还有 public/native/visual-assets 下两份 CSS、中文词条以及 scripts/studio-app.mjs 明确列出的 Rust 素材库模块。其余 Tauri 命令和系统能力仍由桌面端维护。修改快照中的文件请在独立仓库提交并发布，避免本地摘要校验失败。

## 发布与集成

1. 在独立仓库完成 `bun run verify`、`bun run test:native`、`bun run smoke:native`，推送与 package.json 一致的 vX.Y.Z 标签。CI 通过后发布 studio-visual-assets.json。
2. [视觉中心工作流](../.github/workflows/studio-visual-assets.yml) 每六小时检查稳定版，在 Actions 中也可选择 main 手动运行。只读任务验证版本、提交、SHA-256、SDK 和路径，执行类型检查、翻译覆盖和前端回归。更新涉及 Rust 代码时还运行对应的库测试。
3. 独立写入任务以已验证的版本和摘要重新获取快照，提交源码和 studio-visual-assets.lock.json 并创建升级 PR。核对差异，按 GitHub 提示批准运行检查，通过后合并。需要回退时将该 PR 整体 revert。

在桌面仓库手动检查、更新并校验四个应用的锁文件可使用以下命令。

```sh
bun run apps:check visual-assets
bun run apps:update visual-assets
bun run apps:verify
node --test scripts/studio-visual-assets.test.mjs
```
