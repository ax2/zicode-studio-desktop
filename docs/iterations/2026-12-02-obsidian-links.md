# v0.8.0 · 预览 Obsidian 文件双链

在插件管理安装 `obsidian-links-0.1.1-candidate-01`，核对并授权 `resource.read`。从 0.1.0 换包时需要重新核对并授权。在工具中心搜索「预览 Obsidian 文件双链」，确认共享一份本机 UTF-8 Markdown 后手动执行。

报告显示双链、标题和块锚点、别名、嵌入引用及所在行号。链接目标以纯文本显示。Markdown 代码、YAML 前置元数据、HTML 标记、Obsidian 注释和转义开头按已验证规则跳过。文件最多 32 KiB，一条记号最多 256 字节，最多显示前 24 条。包含双链且 Markdown 结构字符及换行过密时提示拆分文件。

## Windows 首版验收（0.1.0）

- 冻结包 8 件、380,303 字节，目录索引 SHA-256 `4948dfb08252782a41f1fcc010dde6697c71da1f9033e870b8c4d45b157de43c`，WASM SHA-256 `b2e185825068f7c325b67ccef5b05dc483cf7636be4c42a6d4ffe13850c329f1`。[冻结包](../../tests/fixtures/devtools-windows-file-tools/obsidian-links-0.1.0-candidate-01) · [逐件收据](../../tests/fixtures/devtools-windows-file-tools/obsidian-links-0.1.0-candidate-01-verification.json)
- 17 项实际 Windows Worker 与提供方原生适配器对照通过。验证中英文锚点与别名、代码排除、32 KiB 密集双链、明确的结构预算错误、原文件逐字节保留。沿用现有 Worker 燃料和输出预算。[提供方源码](https://github.com/ax2/zi-devtools/commit/00d53016a0dd9a5bb4981203f886777c1993a5ba)
- Windows Studio 正常插件管理和工具中心通过确认后执行、双链与嵌入预览、行内代码排除和撤权清空。重启后启用状态保留，重新确认并执行结果相同。Windows Debug 隔离回执 SHA-256 `E6C2F382CDF4275C506013C2677B77D05177EEC334B3DBFE0C7932D11A11FAF0`。

更广的 Vault 目录检索、链接解析、反向链接、冲突处理及写回继续由 [#29](https://github.com/ax2/zicode-studio-desktop/issues/29) 跟踪。Windows 系统选文件和安装包随批次集中验收。

## 普通 Markdown 标记误报修复（0.1.1）

普通 Markdown 链接的地址和标题、图片及引用定义里的双括号会被跳过。同名的正文双链和 Obsidian 嵌入仍显示，沿用原来的文件大小上限、结果条数上限和 Worker 预算。

- 冻结候选由 ZiDevTools 提交 `808d0d973b58c15ff58d2f9fc4bf3a6941f9f8a2` 构建。8 件共 386,840 字节。目录索引 SHA-256 `78596deaa52eec76b0aefc51ac35a4ccc38776ae6c6d8097ada08a12c2fffce8`，WASM `d9441bdeb86b53ecaf31a5889a79e7c658cbb12d28b41ece755cbe6a1eef76cd`。22 项实际 Windows Worker 与提供方原生适配器对照通过。 [冻结包](../../tests/fixtures/devtools-windows-file-tools/obsidian-links-0.1.1-candidate-01) · [逐件收据](../../tests/fixtures/devtools-windows-file-tools/obsidian-links-0.1.1-candidate-01-verification.json)
- 在隔离 Windows Studio Debug `005d0b0795de1b31684e530d4e7f6c9486231e50` 通过真实安装和工具中心回放。真实磁盘合成文件在 0.1.0 中得到 6 条，包括 4 条误报。换包后 0.1.1 先禁用并要求重新授权，授权后只显示两条真实结果。重启后启用和授权保留，重新共享执行得到相同报告。每次都确认共享前禁止执行、取消共享清除结果、文件 SHA-256 保持。
- 三阶段运行回执 SHA-256 `94ebc33b2819083f228ca254dfda725c11ae83840f285053a9c20dcd4b45c21b`，重启前后报告 SHA-256 `46c179896b48351fd60108c4f35a1fff6edefa2b65eee63fef6dabd8b3d5e5f4`。自动化将合成磁盘文件选入正常表单，Windows 系统文件对话框留待集中验收。
