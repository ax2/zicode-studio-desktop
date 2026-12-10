# 原图转 ASCII 字符画资源接口

Studio #28 和 ZiDevTools 提供方共用此预览协议。Tool Center 使用本机文件选择和逐次资源确认。用户执行后可查看等宽字符画或走既有另存确认来保存 TXT。

- 能力属于插件 com.zicode.devtools.ascii-art-image，能力 ID 为 devtools.ascii.image.render。Host 按 resource.wasi.image.ascii.v1 和精确版本 =1.0.0-preview.1 协商。清单需要 output.schema.v1、resource.input.types.v1、resource.output.types.v1 和 resource.read。
- 输入使用 resource.wasi.input.draft2。每次供给一张明确确认的 PNG、JPEG 或 WebP，压缩字节最多 10 MiB，Worker 在解码前检查最长边不超过 20,000 像素，总像素不超过 20,000,000。输入参数 width 为 8–120 的整数，产品表单默认 80。
- 使用现有隔离图片 Worker 预算。线性内存 256 MiB，燃料 300 亿，Host 等待上限 10 秒。资源调用继续使用现有取消、授权重查和并发门。
- 输出使用 resource.wasi.output.draft1。成功时返回 ok、width、height、byteLength 和一个 text/plain 资源。高度为 1–120，输出每行包含 width 个字符，结尾为 LF。字符只使用从暗到亮排列的十个 ASCII 字符。Host 校验行宽、字符范围和字节数。失败时返回结构化错误，输出资源数为零。
- 用户确认分享原图后 Worker 仅读取快照。预览与另存使用已经登记的派生资源，写入仍需确认。

## Windows 验收

- 隔离 Windows Host 安装并发现冻结候选。显式授予读取权限并确认一张 PNG 后，生产 Worker 生成 36 字节的字符画。结果内容和 SHA-256 读回一致。拒绝另存确认时未创建文件，确认后保存的 TXT 与预览逐字节相同。
- 已通过 28 项真实 Worker 对照，包括 2,000 万像素 PNG、16 位 PNG、带透明度的 WebP、大 JPEG、10 MiB、每边 20,000 像素、超限以及损坏图片。原生成功结果与 Worker 逐字节相同。冻结前发现的异常宽高内存错误保留在提供方回执，最终版本在解码前明确拒绝超边图片。
- 63 项前端定向测试覆盖文件选择、显式授权和预览行为，其中字符画验证保留每行空格和换行。另存由隔离 Host 的实际确认链路验证。系统对话框的实物结果见下节。
- 提供方 [ZiDevTools #17](https://github.com/ax2/zi-devtools/pull/17)。[冻结候选](../../tests/fixtures/devtools-windows-file-tools/ascii-art-image-0.1.0-candidate-01)和[外部回执](../../tests/fixtures/devtools-windows-file-tools/ascii-art-image-0.1.0-candidate-01-verification.json)由 Studio 校验通过，共 8 文件、945,556 字节。目录索引 SHA-256 为 4e2e1f5bd3f9c1099905b6f388259b4c328d41b99878950a9f23b5bc47d13786。

## Windows 原图与另存实测

在 v0.8.12 R2 Windows 候选（构建 48579895087，源码 `b1d0b735`）的隔离资料中，从普通工具中心打开冻结的图片字符画插件 0.1.0。每张合成原图都经 Windows「打开」对话框选择，再单独确认共享。确认前执行按钮禁用，Host 未收到资源准备、上传、提交或执行请求。

| 原图 | 实际 Worker 输出 | 预览校验 |
| --- | --- | --- |
| PNG | 8 列 × 3 行，27 字节 | 行宽、空格、末尾 LF 和 SHA-256 与冻结用例一致 |
| JPEG（2,000 万像素） | 120 列 × 48 行，5,808 字节 | 同上 |
| 透明 WebP（2,000 万像素） | 120 列 × 48 行，5,808 字节 | 同上 |
| 损坏 PNG | Worker 拒绝，无输出 | 切换原图或执行失败后，旧结果无法预览或另存 |

用 PNG 的结果实测公共 TXT 保存流程。取消 Windows「另存为」不会创建文件。再次选址并明确确认后，磁盘上的 TXT 与预览逐字节一致，四份原图摘要保持一致。本轮只对 PNG 的结果实测 TXT 保存，JPEG 和 WebP 已核对预览。Explorer 拖放和系统剪贴板仍待复核。[Windows 验收回执](https://github.com/ax2/zicode-studio-desktop/issues/1225#issuecomment-7594988922)
