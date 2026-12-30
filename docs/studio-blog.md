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

## 博客配图接口

博客调用已注入的 `StudioModels`，沿用博客单独选择或 Studio 默认模型。写作台先展示提示词和目标模型，用户点生成后才请求绘图数据。浏览器绘制 1600 × 900 PNG，原图不随请求发送。

- `blog_workspace` 的列表结果通过 `imageImport` 和 `generatedImages` 声明可用操作。两者都要求当前选中站点的 `site` 和 `collection`。旧版博客可以忽略这两个标志。
- `importImage` 接受 `text` 中的 PNG data URI，限制为 8 MiB、宽高各 4096 像素以内。按内容散列写入 Astro 的 `public/uploads` 或 Hugo 的 `static/uploads`，不覆盖已有文件。返回的 `/uploads/<sha256>.png` 可用作 `readGeneratedImage` 的 `path`，回读前检查路径、散列和图片内容。
- Windows 独立版在同一场景的公开设置旁发现 `blog-art-v1.json`。最近共享设置的常规桌面窗口通过仅限本机的随机命名管道提供服务。连接检查无需发送文章。每张图请求都要核对模型指纹，弹窗显示目标和提示词，确认后调用已有博客模型服务。只返回绘图字段或错误码。拒绝或断开连接时停止，已发出的调用仍可能产生费用。
- 旧宿主缺少导入能力时保留下载。没有匹配的正在运行的桌面时，独立版可以准备提示词，也可自行显式配置可信的图片服务。两端操作都不触发发布。

## 桌面集成

在独立仓库更新 package.json，依次执行 `bun run verify`、`bun run test:native` 和 `bun run smoke:native`，提交并推送对应的 vX.Y.Z 标签。GitHub Release 发布成功后，主仓库定时检测稳定版，自动创建只包含锁文件的 PR，检查全部通过后自动合并。详见[应用恢复与自动升级](studio-apps.md)。

主仓库只跟踪版本锁和宿主代码，首次安装需要联网。在桌面仓库手动验证或更新可运行以下命令。

```sh
bun run apps:restore blog
bun run apps:verify
bun run apps:check blog
bun run apps:update blog
```
