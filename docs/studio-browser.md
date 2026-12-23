# 浏览器独立开发与集成

[ax2/zicode-studio-browser](https://github.com/ax2/zicode-studio-browser) 维护 com.zicode.browser。

## 边界

- 子仓库负责 public/native/browser 下的浏览器界面、样式、测试、中文词条、Rust 书签与历史记录及其测试、页面捕获与阅读提取脚本。具体路径见 scripts/studio-app.mjs。
- 桌面端提供 public/native/studio-browser-sdk.js，保留 WebView2 引擎、原生窗口、Tauri 命令、配置与凭据、下载、跨应用协作及权限策略。应用声明的 SDK 接口版本必须与桌面一致。兼容的 SDK 修订版可以单独升级。
- 独立仓库运行 `bun install --frozen-lockfile` 后，`bun run dev` 使用内存数据，`bun run dev:native` 使用独立 SQLite 测试库。两者均使用离线模拟页面。真实网页和原生能力需要在桌面端验证。

## 桌面集成

在独立仓库更新 package.json，依次执行 `bun run verify`、`bun run test:native` 和 `bun run smoke:native`，提交并推送对应的 vX.Y.Z 标签。GitHub Release 发布成功后，主仓库定时检测稳定版，自动创建只包含锁文件的 PR，检查全部通过后自动合并。详见[应用恢复与自动升级](studio-apps.md)。

主仓库只跟踪版本锁和宿主代码，首次安装需要联网。在桌面仓库手动验证或更新可运行以下命令。

```sh
bun run apps:restore browser
bun run apps:verify
bun run apps:check browser
bun run apps:update browser
```
