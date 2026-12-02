# v0.8.0 · 预览 OpenAPI 请求草稿

在插件管理安装 `openapi-draft-0.1.0-candidate-01`，核对并授权 `resource.read`。到工具中心搜索「预览 OpenAPI 请求草稿」，确认共享一份本机 OpenAPI 3.0 或 3.1 JSON，选择方法、填写规范中的相对路径，再点击执行。

预览显示路径、查询、请求头和 Cookie 参数的名称、必填状态、敏感提示，以及认证方案声明和正文媒体类型。目录只显示草稿字段，服务器地址、示例、默认值和认证内容留在原件。文件最多 64 KiB，最多列出 32 个参数和 32 种媒体类型。受支持的参数与请求体引用限于同一份规范。预览只读取已确认的快照。

## Windows 验收

- 冻结包 8 件、197,451 字节，目录索引 SHA-256 `70ee475b9c1af6bdf83489d9355d5312bd25487e765f61a9a5c1c890b2c6d073`，WASM SHA-256 `d1c6b9edf096fb2acb9b574647ea4ea4c33db1880cafc79b565cfe43e9a0a427`。[冻结包](../../tests/fixtures/devtools-windows-file-tools/openapi-draft-0.1.0-candidate-01) · [逐件收据](../../tests/fixtures/devtools-windows-file-tools/openapi-draft-0.1.0-candidate-01-verification.json)
- 20 项实际 Windows Worker 与提供方原生适配器对照通过。覆盖 64 KiB 上限、无效 UTF-8、重名键、同文件引用、结构和结果边界以及原件完整性。沿用现有 Worker 预算。[提供方源码](https://github.com/ax2/zi-devtools/commit/6b9b534fec238e3d55a22ece111bead5022017f6)
- Windows Studio 正常插件管理和工具中心通过授权、确认共享、指定方法与路径后预览、撤权和重启复验。合成规范中的摘要正文没有出现在纯文本结果。Windows Debug 隔离回执 SHA-256 `123E9665253F01CD89A33BF1746709B86D6723632C21BB2A01A9ED34FE1DF0A1`。

完整规范校验、YAML、通用模式引用及互动请求编辑继续由 [#29](https://github.com/ax2/zicode-studio-desktop/issues/29) 跟踪。Windows 系统选文件和安装器留批次集中验收。
