# Studio 第一方应用与博客升级

[独立仓库](https://github.com/ax2/zicode-studio-blog) 负责博客 UI、CSS、中文词条、测试及 site、catalog、assets、homepage、image_usage 五个 Rust 模块。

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

在独立仓库更新 package.json，依次执行 `bun run verify`、`bun run test:native` 和 `bun run smoke:native`，提交并推送对应的 vX.Y.Z 标签。GitHub Release 发布成功后，主仓库定时检测稳定版，自动创建只包含锁文件的 PR，检查全部通过后自动合并。详见[应用恢复与自动升级](studio-apps.md)。

主仓库只跟踪版本锁和宿主代码，首次安装需要联网。在桌面仓库手动验证或更新可运行以下命令。

```sh
bun run apps:restore blog
bun run apps:verify
bun run apps:check blog
bun run apps:update blog
```
