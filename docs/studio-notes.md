# 独立开发备忘应用

[Studio Notes](https://github.com/ax2/zicode-studio-notes) 维护备忘的 React 界面、测试、样式、中文词条和 Rust 文档模型、Markdown 文件读写、移动历史及校验。桌面项目提交可离线构建的源码快照，范围见 [导入脚本](../scripts/studio-app.mjs)。修改快照中的代码时请先在独立仓库发布。

## 开发和调试

```powershell
git clone https://github.com/ax2/zicode-studio-notes.git
cd zicode-studio-notes
bun install --frozen-lockfile
bun run dev
```

使用 Node.js 22 与 Bun 1.4.3。安装 Rust stable 和系统编译工具后可运行 `bun run dev:native`。内存模式刷新会重置笔记。原生模式在独立的 SQLite 中持久化调试快照，默认位于 .cache/dev-notes，可用 STUDIO_NOTES_DEV_DIR 指定其他专用目录。请使用示例数据。生产笔记库、云同步、凭据、附件、托盘和跨应用功能由桌面宿主管理。

## 发布和接入

1. 在独立仓库更新 package.json 版本并运行 `bun run verify`、`bun run test:native`、`bun run smoke:native`。
2. 先推送 main，再单独推送对应的 vX.Y.Z 标签。Windows CI 通过后将 studio-notes.json 发布至 GitHub Release。
3. [Studio Notes integration](../.github/workflows/studio-notes.yml) 每六小时检查一次，也可在 GitHub Actions 选 main 手动触发。只读任务核对稳定版本、提交、摘要、SDK 与文件范围，运行类型、翻译与集成测试。原生模块变化时再执行备忘库测试。
4. 写入任务从干净的工作区按相同版本和摘要重新导入，自动为每个新版本创建一次 PR。核对差异，按 GitHub 提示批准检查，待通过后合并。

在桌面项目根目录也可手动运行以下命令。

```powershell
bun run apps:check notes
bun run apps:update notes
bun run apps:verify
```

如需固定来源，在 update 命令后追加版本号和 SHA-256。升级时一并提交应用快照和 studio-notes.lock.json，回滚时撤销整个升级提交并重新校验。项目不会在启动时下载或执行未经合并的代码。
