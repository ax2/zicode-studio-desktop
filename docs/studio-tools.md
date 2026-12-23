# 工具中心与快捷工具

[ax2/zicode-tools](https://github.com/ax2/zicode-tools) 是工具中心和快捷工具的开发仓库。其稳定版本由 [studio-tools.lock.json](../studio-tools.lock.json) 固定，使用 `com.zicode.tools` 和 Studio SDK 1.0。应用发布与桌面安装包发布可以分开进行。

| 位置 | 维护范围 |
| --- | --- |
| [工具仓库](https://github.com/ax2/zicode-tools/tree/main/src) | 目录、筛选、快捷入口、输入、结果、工作台、测试、样式和中文词条 |
| [共享适配器](https://github.com/ax2/zicode-studio-sdk/tree/main/shared/frontend/src/studio-tools) | `@zicode/studio-sdk/tools`，共享搜索、收藏、结果、文件授权界面、图片及下载接口 |
| 桌面宿主 | 工作区、插件安装、权限、文件授权、执行、持久化、系统入口及托盘 |
| [ZiDevTools](https://github.com/ax2/zi-devtools) | 独立的候选插件、版本化合同、来源、收据与验证样例 |

## 独立开发

在工具仓库运行 `bun install --frozen-lockfile`。使用 `bun run dev` 在 5196 端口调试内存样例，或使用 `bun run dev:native` 在 5186 端口通过 Node WASI 调试固定的 Compare 样例。运行 `bun run verify`、`bun run test:native` 和 `bun run smoke:native`。详细步骤见[工具仓库说明](https://github.com/ax2/zicode-tools#readme)。

开发样例不随桌面安装。后续按需引入 ZiDevTools 插件时，核对候选身份、许可、完整文件收据和输入输出合同，分开验证独立计算、桌面权限和用户资料兼容性。工具仓库及桌面构建均无需读取 ZiDevTools 的工作目录。

## 桌面集成

```sh
bun run apps:restore
bun run apps:verify
node --test scripts/studio-sources.test.mjs scripts/studio-tools.test.mjs
bun run typecheck
node scripts/check-i18n-coverage.mjs
bun run build:frontend
node node_modules/vitest/vitest.mjs run frontend/src/features/toolCenter/ frontend/src/features/commandPalette/
```

`studio-tools.json` 的 `src/` 恢复到 `frontend/src/features/toolCenter/`。原快捷工具和测试已归到同一应用目录。样式和词条分别恢复到 `public/native/plugins/tool-center.css` 与 `public/locales/zh-CN/tools.js`。桌面只跟踪版本锁、适配器、宿主和集成检查。上述应用文件由 Git 忽略。本地修改会阻止恢复覆盖，应先保存至独立仓库。

[单独检查工具更新](../.github/workflows/studio-tools.yml) 使用与[统一工作流](../.github/workflows/studio-app-upgrades.yml) 相同的检查和合并条件。本地手动检查可用 `bun run apps:check tools`。需要复现某版时在独立工作树检出对应的桌面提交，再按锁恢复。详见[应用开发与自动升级](studio-apps.md)。

[统一 Project](https://github.com/users/ax2/projects/4) 使用「工具」模块。应用问题在工具仓库建立，按 `tools#1` 的形式计入发行清单。宿主和跨仓库事项由 Studio 处理并保留关联链接。
