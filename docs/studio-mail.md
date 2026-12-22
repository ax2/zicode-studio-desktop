# 邮件应用的开发和集成

[Studio Mail](https://github.com/ax2/zicode-studio-mail) 是邮件界面、样式、中文词条及部分 Rust 本地存储模块的开发仓库。桌面项目提交一份经校验的源码快照，正常构建无需克隆子仓库。文件范围由 [导入脚本](../scripts/studio-app.mjs) 限定。修改快照中的文件时，先在子仓库开发并发布，以免下一次升级覆盖改动。

## 独立开发

```powershell
git clone https://github.com/ax2/zicode-studio-mail.git
cd zicode-studio-mail
bun install --frozen-lockfile
bun run dev
```

使用 Node.js 22、Bun 1.4.3。安装 Rust stable 和编译工具后可改用 `bun run dev:native`，用 SQLite 调试草稿、签名和偏好。内存模式刷新即重置。两种模式均使用虚构账号和示例邮件。可指定 `STUDIO_MAIL_DEV_DIR` 为独立的可写目录，切勿指向真实邮箱数据。联网认证、同步、发信、附件和系统密钥由桌面宿主处理。

## 发布和更新

子仓库运行 `bun run verify`、`bun run test:native` 和 `bun run smoke:native`。更新 package.json 版本，推送 main，再推送对应的 vX.Y.Z 标签。发布检查通过后，GitHub Release 提供 studio-mail.json。

[Studio Mail integration](../.github/workflows/studio-mail.yml) 每六小时检查一次，也可在 Actions 中选择 main 立即运行。只读任务校验快照、SDK、类型、词条和界面测试，涉及原生代码时还运行 Rust 测试。写入任务从干净的工作区重新校验同一版本和摘要，并为每个新版本创建一次 PR。按 GitHub 提示批准工作流运行，核对差异和检查结果后合并。

在桌面仓库根目录手动检查或更新时，先确认工作区干净。

```powershell
bun run apps:check mail
bun run apps:update mail
bun run apps:verify
```

可为 update 追加版本号和 SHA-256 来固定来源。将导入文件与 studio-mail.lock.json 一并提交。回滚时撤销整个升级提交，保留前一版的快照与锁文件配对，再运行 `bun run apps:verify`。
