# Studio 第一方应用与博客升级

[独立仓库](https://github.com/ax2/zicode-studio-blog) 负责博客 UI、CSS、中文词条、测试及 site、catalog、assets、homepage、image_usage 五个 Rust 模块。主仓库仍在原路径编译这些文件，保留 Windows 发布用例选择、离线构建和现有 Tauri 命令。studio-blog.lock.json 和这些文件共同组成一个可复现的源码快照。改动先提交到独立仓库，避免直接修改快照。

## 开发

```powershell
git clone https://github.com/ax2/zicode-studio-blog.git
Set-Location zicode-studio-blog
bun install --frozen-lockfile
bun run dev
# 使用真实临时站点的 Rust 服务时改用以下命令
bun run dev:native
```

独立仓库只依赖自身固定的 SDK 和锁文件。内存站点适合调 UI，临时站点可测试 Markdown 读写和冲突。真实文件选择、账号、Git 操作、计划同步、构建、部署及预览权限仍由 Studio 负责。子应用发布不会自动发布用户的博客内容，也不修改已安装的桌面程序。

## 桌面集成

在本仓库运行以下命令。在线命令使用 gh，校验和构建不需要网络。

```powershell
bun run apps:verify
bun run apps:check
bun run apps:update
# 也可显式选择一个较新的版本
bun run apps:update 0.1.1
bun run typecheck
node node_modules/vitest/vitest.mjs run frontend/src/features/blog/ public/native/plugins/plugin-shell.test.js
```

工作流 Studio Blog integration 每 6 小时及手动运行时检查最新稳定版。预检要求本地快照未漂移，验证发布资产 SHA-256、标签提交、应用 ID、精确 SDK 版本、规范化文本和允许写入的路径。只读作业执行测试。只有通过后，单独的写入作业才在干净检出中下载相同摘要的版本并创建升级 PR。它不运行下载的业务代码，也不会自动批准。检查链接附在 PR 正文。已提交过 PR 的版本不会重复提议。若分支已推送但提交 PR 失败，先检查远端分支和摘要，再从该分支创建 PR。

合并后下一次构建即带入新版本。回退时整体还原升级提交，包括锁文件。使用新版本处理有数据迁移的回退。自动升级需要主仓库允许 Actions 创建 PR，默认令牌仍为只读，仅 propose 作业声明仓库内容和 PR 写权限。
