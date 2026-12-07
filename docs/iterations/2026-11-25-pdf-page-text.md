# v0.7.9 · 提取 PDF 单页文本

审核并启用独立插件 com.zicode.devtools.pdf-text 0.1.0 后，从工具中心搜索「提取 PDF 单页文本」。选择一份本机 PDF 并逐次确认，输入页码，点击执行。文件上限 128 KiB、32 页，每次读取一页的嵌入文本，预览最多 6 KiB。结果有总页数、页码、实际输出和截断状态。空白、直接绘制图片且无嵌入文本、其他无可提取文本分别呈现。加密、损坏、错误页码和超限会拒绝。

## Windows 验收

- 由提供方 f0d66c294b186636ac816f6e251425d4d8cc1455 合入 ed71e0accf912e8f71564572f754c6e0fe8176e2。16 个生产 Worker 用例通过，含普通与压缩双页、空页、图像页、无文本矢量页和边界。独立版 10 个原有文档解析测试通过，3 项真实 OCR 原本忽略。[提供方 PR](https://github.com/ax2/zi-devtools/pull/11)
- 实际 Windows Studio 从工具中心确认合成文件后提取压缩双页的第 2 页。撤权清空并禁止执行，图片页报告无嵌入文本，损坏文件拒绝，原件摘要保持。实际回执 SHA-256 ee075dcb293f45e409280791538c33877ea0acd430918b80d25c765f3860b1f3。
- 候选 01 含 8 个文件、568,450 字节，目录 SHA-256 79078d06a6147c0fd091cec803d617dbe6dd24a1219bf9ef326d614ab2c2f926，WASM SHA-256 53e78045dbc16538eed638cb6bec64807ae7e3f8e7ecbb49c27452e20546686f。[候选目录](../../tests/fixtures/devtools-windows-file-tools/pdf-text-0.1.0-candidate-01) · [逐件收据](../../tests/fixtures/devtools-windows-file-tools/pdf-text-0.1.0-candidate-01-verification.json)

原生 Windows 文件选择、OCR、整文档检索与批量提取仍由 #29 跟踪。[接收进度](https://github.com/ax2/zicode-studio-desktop/issues/29)

## v0.8.8 · 另存所选页的完整文本

审核并启用 0.1.1 后，所选页包含完整嵌入文本时，「Studio · 输出文件」会提供 UTF-8 文本预览。点击「预览保存」并明确确认可创建一份新的 TXT。空白页、无嵌入文本的页面及截断结果只显示报告。原 PDF 保持原样。输入限 128 KiB、32 页，预览和完整导出均以 6 KiB 为上限。

- 提供方源码 `f177808ab79c3ea0342e3462b0f407a5424d7405`。原生适配器与生产 Windows Worker 的 18 项对照全部通过，覆盖精确 6 KiB、实际 UTF-8、多页及空白、图片、截断和错误零资源。对照回执 SHA-256 为 `b46763106dce5a7319d6130abfe573dbfab4612fc8c9182eacc79b0c228a1328`。
- 隔离 Windows v0.8.5 Host 使用冻结 0.1.1，从普通工具中心确认共享一份五页合成 PDF。第 2 页确认另存为完整 `café` 加 LF 的 6 字节 TXT，取消第一次保存后总共只落盘一份。第 3 页空白、第 4 页截断、第 5 页图片均无保存资源。撤权清空预览和报告，源 PDF 摘要保持。保存的 TXT SHA-256 为 `7b49b9e063bd91a4f9252b413261f5557b9c570aa61516989499f64a62dbcdd6`，桌面回执为 `167f0472518ac0211ae4b6ed66b85366c8f26be680bc7aa227a3ab9ee931037f`。
- 冻结候选 8 件、574,829 字节，目录索引 SHA-256 为 `0b45e0dcd98d56f8d5bfef6816e73fd10273b6cbccf47fecb574c760be012265`。 [候选目录](../../tests/fixtures/devtools-windows-file-tools/pdf-text-0.1.1-candidate-01) · [逐件收据](../../tests/fixtures/devtools-windows-file-tools/pdf-text-0.1.1-candidate-01-verification.json)

验证使用实际 WebView 文件输入和 Studio 文件保存确认。Windows 系统对话框继续由 [#28](https://github.com/ax2/zicode-studio-desktop/issues/28) 跟踪。
