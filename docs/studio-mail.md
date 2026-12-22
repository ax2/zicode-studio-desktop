# 邮件应用的开发和集成

[Studio Mail](https://github.com/ax2/zicode-studio-mail) 是邮件界面、样式、中文词条及部分 Rust 本地存储模块的开发仓库。

## 独立开发

```powershell
git clone https://github.com/ax2/zicode-studio-mail.git
cd zicode-studio-mail
bun install --frozen-lockfile
bun run dev
```

使用 Node.js 22、Bun 1.4.3。安装 Rust stable 和编译工具后可改用 `bun run dev:native`，用 SQLite 调试草稿、签名和偏好。内存模式刷新即重置。两种模式均使用虚构账号和示例邮件。可指定 `STUDIO_MAIL_DEV_DIR` 为独立的可写目录，切勿指向真实邮箱数据。联网认证、同步、发信、附件和系统密钥由桌面宿主处理。

## 桌面集成

在独立仓库更新 package.json，依次执行 `bun run verify`、`bun run test:native` 和 `bun run smoke:native`，提交并推送对应的 vX.Y.Z 标签。GitHub Release 发布成功后，主仓库定时检测稳定版，自动创建只包含锁文件的 PR，检查全部通过后自动合并。详见[应用恢复与自动升级](studio-apps.md)。

主仓库只跟踪版本锁和宿主代码，首次安装需要联网。在桌面仓库手动验证或更新可运行以下命令。

```sh
bun run apps:restore mail
bun run apps:verify
bun run apps:check mail
bun run apps:update mail
```
