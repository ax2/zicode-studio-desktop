# 视觉创作中心的独立开发与集成

[ax2/zicode-studio-visual-assets](https://github.com/ax2/zicode-studio-visual-assets) 维护 com.zicode.visual-assets 的源码。

## 开发

在独立仓库运行 `bun install --frozen-lockfile`，用 `bun run dev` 启动内存模式或 `bun run dev:native` 启动 Rust 和 SQLite 模式。开发环境只处理本地缩略预览，创作方案离线预览，不上传文件或调用真实模型。桌面端负责真实文件、凭据、生成、备份、导出和插件生命周期。

依赖恢复后，应用前端位于 frontend/src/features/visualAssets。随版本更新的还有 public/native/visual-assets 下两份 CSS、中文词条以及 scripts/studio-app.mjs 明确列出的 Rust 素材库模块。其余 Tauri 命令和系统能力仍由桌面端维护。修改快照中的文件请在独立仓库提交并发布，避免本地摘要校验失败。

## 桌面集成

在独立仓库更新 package.json，依次执行 `bun run verify`、`bun run test:native` 和 `bun run smoke:native`，提交并推送对应的 vX.Y.Z 标签。GitHub Release 发布成功后，主仓库定时检测稳定版，自动创建只包含锁文件的 PR，检查全部通过后自动合并。详见[应用恢复与自动升级](studio-apps.md)。

主仓库只跟踪版本锁和宿主代码，首次安装需要联网。在桌面仓库手动验证或更新可运行以下命令。

```sh
bun run apps:restore visual-assets
bun run apps:verify
bun run apps:check visual-assets
bun run apps:update visual-assets
```
