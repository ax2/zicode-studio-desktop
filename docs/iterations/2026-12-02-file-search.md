# v0.8.0 · 搜索本机文本文件

在插件管理选择 `file-search-0.1.0-candidate-01` 目录，核对并授权 `resource.read`，再到工具中心搜索「搜索本机文本文件」。选择并确认共享一至两份 UTF-8 文本或日志，输入区分大小写的字面关键词，再点击执行。

文件合计最多 128 KiB，关键词最多 128 个 UTF-8 字节。结果按文件和行号排列，最多显示 32 条及每条 192 字节的摘录。找到第 33 条匹配时会标记后续结果已省略。全文先校验 UTF-8 和空字节，结果使用文件序号定位，源文件保持原样。

## Windows 验收

- 候选包 8 件、166,872 字节，目录索引 SHA-256 `0d78a014baca3673d6281d922ed3db3b8f9f539d549108be067cf81834ea2d2a`，WASM SHA-256 `7966e1f592b912a278039f77aaf3e91591cc204094031e29cad076b96eea3748`。[冻结包](../../tests/fixtures/devtools-windows-file-tools/file-search-0.1.0-candidate-01) · [逐件收据](../../tests/fixtures/devtools-windows-file-tools/file-search-0.1.0-candidate-01-verification.json)
- 提供方原生适配器与实际 Windows Worker 的 17 个固定向量均通过。覆盖单文件和双文件的 128 KiB 边界、65,536 行密集命中、末行命中、错误编码和输出字节上限。损坏快照在执行前拒绝。保持现有 Worker 预算。[提供方源码](https://github.com/ax2/zi-devtools/commit/53fd2141321ba7624e8ea4d02bd2cc649aa07f06)
- 真实 Windows Studio 的插件管理确认 `resource.read`，工具中心使用两份同名合成文件。选择文件后仍须明确共享并手动执行，结果按序号区分，撤权清空结果。重新启动后插件仍启用，相同操作再次通过。正常入口使用 Windows Debug 的私有资料诊断副本，日志 SHA-256 `3D562FD002240D6D2F6ED906AC9FEB9926A5A24A4C5351F11AFE8ECB3C50653C`。

Windows 系统选包、系统选文件界面和安装器留待集中验收。目录递归、忽略规则、独立版入口及后台索引继续由 [#29](https://github.com/ax2/zicode-studio-desktop/issues/29) 跟踪。
