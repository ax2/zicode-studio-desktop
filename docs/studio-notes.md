# 独立开发备忘应用

[Studio Notes](https://github.com/ax2/zicode-studio-notes) 维护备忘的 React 界面、测试、样式、中文词条和 Rust 文档模型、Markdown 文件读写、移动历史及校验。

## 开发和调试

```powershell
git clone https://github.com/ax2/zicode-studio-notes.git
cd zicode-studio-notes
bun install --frozen-lockfile
bun run dev
```

使用 Node.js 22 与 Bun 1.4.3。安装 Rust stable 和系统编译工具后可运行 `bun run dev:native`。内存模式刷新会重置笔记。原生模式在独立的 SQLite 中持久化调试快照，默认位于 .cache/dev-notes，可用 STUDIO_NOTES_DEV_DIR 指定其他专用目录。请使用示例数据。生产笔记库、云同步、凭据、附件、托盘和跨应用功能由桌面宿主管理。

## 桌面集成

在独立仓库更新 package.json，依次执行 `bun run verify`、`bun run test:native` 和 `bun run smoke:native`，提交并推送对应的 vX.Y.Z 标签。GitHub Release 发布成功后，主仓库定时检测稳定版，自动创建只包含锁文件的 PR，检查全部通过后自动合并。详见[应用恢复与自动升级](studio-apps.md)。

主仓库只跟踪版本锁和宿主代码，首次安装需要联网。在桌面仓库手动验证或更新可运行以下命令。

```sh
bun run apps:restore notes
bun run apps:verify
bun run apps:check notes
bun run apps:update notes
```
