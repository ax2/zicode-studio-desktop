# v0.8.0 · 预览 Obsidian 文件双链

在插件管理安装 `obsidian-links-0.1.0-candidate-01`，核对并授权 `resource.read`。在工具中心搜索「预览 Obsidian 文件双链」，确认共享一份本机 UTF-8 Markdown 后手动执行。

报告显示双链、标题和块锚点、别名、嵌入引用及所在行号。链接目标以纯文本显示。Markdown 代码、YAML 前置元数据、HTML 标记、Obsidian 注释和转义开头按已验证规则跳过。文件最多 32 KiB，一条记号最多 256 字节，最多显示前 24 条。包含双链且 Markdown 结构字符及换行过密时提示拆分文件。

## Windows 验收

- 冻结包 8 件、380,303 字节，目录索引 SHA-256 `4948dfb08252782a41f1fcc010dde6697c71da1f9033e870b8c4d45b157de43c`，WASM SHA-256 `b2e185825068f7c325b67ccef5b05dc483cf7636be4c42a6d4ffe13850c329f1`。[冻结包](../../tests/fixtures/devtools-windows-file-tools/obsidian-links-0.1.0-candidate-01) · [逐件收据](../../tests/fixtures/devtools-windows-file-tools/obsidian-links-0.1.0-candidate-01-verification.json)
- 17 项实际 Windows Worker 与提供方原生适配器对照通过。验证中英文锚点与别名、代码排除、32 KiB 密集双链、明确的结构预算错误、原文件逐字节保留。沿用现有 Worker 燃料和输出预算。[提供方源码](https://github.com/ax2/zi-devtools/commit/00d53016a0dd9a5bb4981203f886777c1993a5ba)
- Windows Studio 正常插件管理和工具中心通过确认后执行、双链与嵌入预览、行内代码排除和撤权清空。重启后启用状态保留，重新确认并执行结果相同。Windows Debug 隔离回执 SHA-256 `E6C2F382CDF4275C506013C2677B77D05177EEC334B3DBFE0C7932D11A11FAF0`。

更广的 Vault 目录检索、链接解析、反向链接、冲突处理及写回继续由 [#29](https://github.com/ax2/zicode-studio-desktop/issues/29) 跟踪。Windows 系统选文件和安装包随批次集中验收。
