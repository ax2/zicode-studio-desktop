# 浏览器独立开发与集成

[ax2/zicode-studio-browser](https://github.com/ax2/zicode-studio-browser) 维护 com.zicode.browser。桌面仓库保存源码快照与 studio-browser.lock.json，构建时无需访问子仓库。

## 边界

- 子仓库负责 public/native/browser 下的浏览器界面、样式、测试、中文词条、Rust 书签与历史记录及其测试、页面捕获与阅读提取脚本。具体路径见 scripts/studio-app.mjs。
- 桌面端提供 public/native/studio-browser-sdk.js，保留 WebView2 引擎、原生窗口、Tauri 命令、配置与凭据、下载、跨应用协作及权限策略。SDK 版本必须完全匹配。
- 独立仓库运行 `bun install --frozen-lockfile` 后，`bun run dev` 使用内存数据，`bun run dev:native` 使用独立 SQLite 测试库。两者均使用离线模拟页面。真实网页和原生能力需要在桌面端验证。

## 更新

在独立仓库修改快照内源码。完成 `bun run verify`、`bun run test:native` 与 `bun run smoke:native` 后推送对应版本标签。Windows CI 发布 studio-browser.json。

[Studio Browser integration](../.github/workflows/studio-browser.yml) 每六小时检查稳定版，也可在 main 手动运行。只读任务校验标签提交、版本、摘要、路径及 SDK，运行五个应用的快照校验、主项目类型、翻译和浏览器回归。原生目录发生变化时还执行 Rust 书签和历史测试。独立写入任务按验证通过的版本和摘要下载，创建升级 PR。核对变更并按 GitHub 提示批准检查，全部通过后合并。回滚时整体 revert 对应 PR。

```sh
bun run apps:check browser
bun run apps:update browser
bun run apps:verify
node --test scripts/studio-browser.test.mjs
```
