## Compare 0.1.1 正则文件导入回归

工具中心「正则表达式匹配」在 Compare 0.1.0 和 0.1.1 均可导入不超过 8 KiB 的 UTF-8 文本。撤销导入恢复原正文，同时保留编辑后的正则。导入与执行需要分别操作。

隔离 Windows Studio 使用同一冻结包对比归档候选前端和修复前端。通过实际网页文件输入导入含中文和 CRLF 的日志，核对手动执行、原件摘要、取消保存无产物及确认后产物回读。保留 TXT 另存入口，系统文件对话框随 Windows 批次验收。 [冻结包](../../tests/fixtures/devtools-compare-precise/compare-0.1.1-candidate-01)

## 2026-12-08 开发补充 · ZiDevTools 任务历史检查

确认共享一份本机 ZiDevTools v1 任务历史 SQLite 静态副本后，工具中心可查看完成、失败和取消的数量及耗时。独立 Windows Studio 已验证授权、执行、撤权和重启。 [范围与冻结包](../iterations/2026-12-08-task-history.md)

## 2026-12-03 开发补充 · JWT 内容文件与报告

工具中心「JWT 内容」可从一份不超过 8 KiB 的 UTF-8 `.jwt` 或 `.txt` 填入草稿。点击执行后，可单独下载本次的 TXT 解码报告。报告展示 Header 和 Payload，并提示签名、有效期和可信度未经验证。

Windows 隔离 Studio 使用同一份冻结的 Inspect 0.1.5 包回放前后版本。插件在审核启用前停用，补丁沿用原权限。旧界面仅能粘贴，更新后的界面可选择带 BOM 和 CRLF 的合成文件，手动执行后下载真实 Worker 的完整报告。磁盘报告逐字节匹配，原件保持。验证还覆盖 8192 字节文件成功执行、8193 字节及无效 UTF-8 拒绝、拒绝后保留草稿。下载只在点击后生成，重载并打开工具时草稿和结果为空。

冻结包索引 SHA-256 为 `4c8519836eb542c94aa9dd55870066d2959b10abbee1a4095d14355f71023245`，报告为 `6f34358cf91b33374d6150ef1a44cb367c7a48ca8581a80d026e6303c61c1b4c`，Windows 边界回放收据为 `b932dbefc286eaf3dbae7d17687f95cbe06ead8eaa18ef9446b75dd6659f9b23`。验证通过 WebView 文件输入完成，Windows 系统对话框留待集中验收。 [冻结包](../../tests/fixtures/devtools-inspect-strict-yaml/inspect-0.1.5-candidate-01)

## 2026-12-02 开发补充 · OpenAPI 请求草稿

工具中心可从已确认的一份 OpenAPI JSON 查看指定操作的字段和媒体类型。隔离 Windows Studio 已实测授权、执行、撤权和重启。[范围与冻结包](../iterations/2026-12-02-openapi-draft.md)

## 2026-12-02 开发补充 · Obsidian 双链预览

工具中心可从已确认的一份 Markdown 文件查看双链、锚点、别名和嵌入引用。0.1.1 排除普通 Markdown 链接、图片和引用定义里的误报，已在 Windows Studio 验证换包、重新授权、准确预览以及重启。 [范围与冻结包](../iterations/2026-12-02-obsidian-links.md)

## 2026-12-02 开发补充：本机文本文件检索

工具中心新增「搜索本机文本文件」。确认共享一至两份 UTF-8 文本或日志，按字面查询，显示行号和摘录。隔离 Windows Studio 已验证安装授权、同名文件区分、撤权和重启。[范围与冻结包](../iterations/2026-12-02-file-search.md)

## 2026-11-26 开发补充：工具中心接收一个文件

`file-intake` 的单文件接力可在工具中心直接选择文件，再从名称匹配的已启用工具中选择接收器。沿用文件共享与单独执行确认。隔离 Windows 已从正常入口验证 JSON 格式化、撤权和重启；资源管理器的实体拖入随下一次 Windows 候选验收。[范围与验证](../iterations/2026-11-26-tool-center-file-intake.md)

## 2026-11-26 开发补充：离线向量比较

`embedding-playground` 的离线比较已接入。确认两份 JSON 向量或一份已有嵌入响应后，显示维度、范数、余弦相似度及欧氏距离。隔离 Windows Studio 验证反序、明确确认、撤销共享、输入原件不变和重启。[范围与冻结候选](../iterations/2026-11-26-offline-embedding.md)

## 2026-11-26 开发补充：ZiDevTools 插件清单预览

`plugins` 的离线清单预览已接入。确认共享 ZiDevTools 声明式 JSON 后，可核对身份、原字节 SHA-256 和最多 64 个工具。隔离 Windows Studio 已验证末页、256 KiB、重复键、撤权和重启。只读取当前文件。[范围与冻结候选](../iterations/2026-11-26-plugin-manifest-preview.md)

## 查找已交付的 Windows 工具

先按源工具 ID 查冻结插件的 `catalog.json` 和分批验证记录，再按记录里的操作 ID、插件版本和安装步骤使用对应工具。例如：

```powershell
$sourceId = 'time-zone'
rg -n -F ('"sourceToolId": "' + $sourceId + '"') tests/fixtures/devtools-windows-file-tools -g catalog.json
rg -n -F -- $sourceId docs/plugins/devtools-all-tools.md docs/iterations
```

冻结目录可以按[下载和摘要核对说明](devtools-public-delivery.md)使用。若只找到验收记录，按该记录定位早期的本机包。对应的验证说明列出工具入口、操作范围和实际检查。

[Windows 全量矩阵](devtools-windows-current.json)记录 2026-10-30 当时的隔离安装结果。后续操作逐批补充在下文和对应的验证记录。选取新迁移项时，先核对最新的验收范围，再使用提供方目录确认独立版的剩余功能。

## 2026-11-26 开发补充：时区工作台搜索与逐行复制

`time-zone` 的 Studio 专用界面支持搜索 IANA 名称和常用中文城市、按顺序添加或移除最多八个目的地，以及逐行复制。隔离 Windows Studio 通过中文窄窗、英文宽窗、取消重试和原有离线换算。[入口与候选](../iterations/2026-11-26-time-zone-view.md)

## 2026-11-26 开发补充：时钟备份检查

`clock-workbench` 的只读备份校验已接入。确认共享本机 v1–v3 JSON 可查看保存时间和脱敏记录摘要。隔离 Windows Studio 已验证 512 KiB 文件、复杂度边界、撤权和重启。[范围与冻结候选](../iterations/2026-11-26-clock-backup.md)

## 2026-11-26 开发补充：时区工作台

`time-zone` 的 IANA 2025b 离线换算已接入。输入一个本地时间可换算到最多八个目的时区，重复时间显示早晚候选，空缺时间显示附近有效分钟。隔离 Windows Studio 已验证批量、非整点偏移与重启重算。[范围与冻结候选](../iterations/2026-11-26-time-zone.md)

## 2026-11-26 开发补充：比较并合并快捷配置

`unified-shortcuts` 的便携配置已可在支持专用档案的 Studio 中预览。确认共享两份独立版 JSON，可检查合并、替换和快捷序列冲突，并明确保存新的可导入 JSON。隔离 Windows Studio 已验证原件保护与重启读回。[范围与冻结候选](../iterations/2026-11-26-shortcut-profile.md)

## 2026-11-26 开发补充：会话文件转 Markdown

`model-chat` 的离线文件导出范围已接入。确认共享独立版会话 JSON 后，可按原顺序将完整问答保存到新的纯文本围栏 Markdown。隔离 Windows Studio 已验证确认保存、原件保持与重启后读回 196,356 字节完整文件。[范围与冻结候选](../iterations/2026-11-26-conversation-markdown.md)

## 2026-11-26 开发补充：运行表格管线并保存 CSV

`pipeline` 的本机配方执行范围已接入。选择并确认一份原生 JSON 配方和一份 UTF-8 表格，可复用原生操作生成带公式保护的新 CSV。隔离 Windows Studio 已验证反序文件角色、两份原件保护、保存和重启。[范围与冻结候选](../iterations/2026-11-26-table-pipeline.md)

## 2026-11-26 开发补充：从文本创建静态知识索引

`rag-index` 的单份 TXT 创建范围已接入。确认共享 UTF-8 TXT 后可创建新的静态 SQLite 索引，并单独授权给关键词检索工具。隔离 Windows Studio 已验证保存、撤权和重启后在同一份索引完成英文 BM25 与中文匹配。[范围与冻结候选](../iterations/2026-11-26-knowledge-index-build.md)

## 2026-11-26 开发补充：本机知识索引关键词检索

确认共享独立版静态知识索引后，可使用同源 BM25 和字面搜索，预览并确认保存 TXT。隔离 Windows Studio 已验证实际排序、中文检索、索引失配拒绝及重启读回。[范围与冻结候选](../iterations/2026-11-26-keyword-index.md)

## 2026-11-26 开发补充：YAML 与 JSON 无损转换

Inspect 0.1.4 双向转换拒绝重复键和无法精确写出的数字。已在隔离 Windows Studio 验证安装、重启和两个文件入口，宽窄窗口下载结果与 Worker 输出一致。[范围与冻结候选](../iterations/2026-11-26-inspect-strict-yaml.md)

## 2026-11-26 开发补充：MCP 客户端配置预览

填写已知的本机 ZiDevTools MCP 服务程序路径，可预览 Codex TOML 或通用 JSON，并确认保存到 Studio 产物。隔离 Windows Studio 已验证预览、保存与重启后读取。[范围与冻结候选](../iterations/2026-11-26-mcp-client-export.md)

## 2026-11-26 开发补充：Python / Django 环境报告查看

确认共享一份本机原生 JSON 后，可查看历史 Python 环境，并分别核对 Django 分发版本和模块来源记录。隔离 Windows Studio 已验证脱敏保存与重启读回。[范围与冻结候选](../iterations/2026-11-26-python-env-report.md)

## 2026-11-26 开发补充：JDK 环境报告查看

确认共享一份本机 JSON 后，可查看独立版采集的 JDK 快照并保存脱敏文本。隔离 Windows Studio 已验证单环境、对照、错误报告、撤权与重启。[范围与冻结候选](../iterations/2026-11-26-jdk-report.md)

## 2026-11-26 开发补充：剪贴片段组合

确认共享一份本机 JSON 后，可按原顺序生成段落、编号、单列 CSV 或 Markdown。隔离 Windows Studio 已验证四种实际保存、撤权和重启读回。[范围与冻结候选](../iterations/2026-11-26-clipboard-compose.md)

## 2026-11-26 开发补充：PNG 截图取色

确认共享一张本机静态 PNG 后，按原始坐标读取单个像素的 RGBA 与 HEX。隔离 Windows Studio 已验证透明 RGB、越界、撤权和重启读回。[范围与冻结候选](../iterations/2026-11-26-screenshot-pixel.md)

## 2026-11-26 开发补充：本机工具目录盘点

在工具中心确认共享一个工作区目录，用一层名称匹配 13 组 Windows 工具入口。隔离 Studio 已验证实际目录读取、预览、取消、确认另存和撤权。[范围与冻结候选](../iterations/2026-11-26-integration-entries.md)

## 2026-11-26 开发补充：录屏章节元数据

确认本机 JSON 章节计划后，可预览并保存完整 FFmpeg 章节元数据。隔离 Windows Studio 已验证按次共享、确认保存和重启读回。[使用范围与冻结候选](../iterations/2026-11-26-recording-chapters.md)

## 2026-11-26 开发补充：图片批处理（小型 PNG）

确认一至两张本机小型静态 PNG 后，可等比缩小并分别保存结果。Windows 隔离 Studio 验证了单份取消、分别保存及重启读回。[使用范围与冻结候选](../iterations/2026-11-26-image-batch-png.md)

## 2026-11-26 开发补充：SQLite 浏览器

确认一份本机静态 SQLite 数据库后，可查看目录、分页阅读普通表并确认保存当前页 CSV。已在隔离 Windows Studio 验证取消、确认保存、重启和撤权。[使用范围与冻结候选](../iterations/2026-11-26-sqlite-browser.md)

## 2026-11-26 开发补充：表格另存 SQLite

工具中心可将确认共享的 CSV、TSV 或 JSON 表格保存为新的 SQLite 单表文件。Windows 隔离 Studio 已验证取消、确认写入、撤权以及重启后逐字节读回。[使用范围与冻结候选](../iterations/2026-11-26-table-sqlite-export.md)

## 2026-11-26 开发补充：原尺寸图片转换

在工具中心搜索「保持原尺寸转换图片」，确认共享一张静态 PNG、JPEG 或 WebP，转换后保持像素宽高。Windows 隔离 Studio 已验证取消、确认另存和重启，超过内嵌预览限制的大图可以直接另存。[范围与冻结候选](../iterations/2026-11-26-image-original-size-convert.md)

## 2026-11-26 开发补充：备忘备份提取 Markdown

在工具中心确认一份 ZiDevTools 备份后，可查看普通备忘并按原序号提取单条 Markdown。Windows 隔离 Studio 已通过逐次共享、取消与确认保存、空正文及重启复验。[范围与冻结候选](../iterations/2026-11-26-memo-backup-extract.md)

## 2026-11-25 开发补充：本地服务配置预检

在工具中心确认读取一份本机服务 YAML，可核对导入前置规则与脱敏摘要。Windows 隔离 Studio 已验证 UTF-8 BOM、16 KiB 边界、撤权及重启。[使用范围与冻结包](../iterations/2026-11-25-service-config-preflight.md)

## 2026-11-25 开发补充：检索评测报告复核

工具中心新增「检索评测报告复核」。确认一份最多 64 KiB 的本机导出后，核对单路检索排名或双路配对的命中与 MRR。Windows 隔离 Studio 已验证两种报告、逐次共享、撤权与重启。[使用范围与冻结包](../iterations/2026-11-25-retrieval-review.md)

## 2026-11-25 开发补充：工具集合导入预览

工具中心新增「工具集合导入预览」。确认本机导出后可按顺序查看集合与成员、模拟重名建议。Windows 隔离 Studio 已验证 128 KiB 边界、同一授权下读到第 512 项、撤权与重启。[使用范围与冻结包](../iterations/2026-11-25-tool-collections.md)

## 2026-11-25 开发补充：提示词模板工具

工具中心新增「提示词变量检查」和「提示词模板展开」。可离线查看变量并预览展开，保留字面双括号和插入值原文。Windows 隔离 Studio 已验证两个入口及重启复算。[使用范围与冻结包](../iterations/2026-11-25-prompt-expansion.md)

## 2026-11-25 开发补充：备忘导入预览

工具中心新增「备忘导入预览」。确认一份本机 Markdown 或 UTF-8 文本，可查看建议标题和正文摘录。Windows 隔离 Studio 已验证完整文件校验、128 KiB 正文边界、撤权及重启复算。[使用范围与冻结包](../iterations/2026-11-25-memo-text-preview.md)

## 2026-11-25 开发补充：ICS 重复截止预览

工具中心新增「ICS 重复截止预览」。确认一份最多 16 KiB 的本机 ICS 后，可将单条日程的重复次数换算为最后一次开始及包含式截止。Windows 隔离 Studio 已验证真实执行、逐次共享、撤权和重启复算。[使用范围与冻结包](../iterations/2026-11-25-ics-count-cutoff.md)

## 2026-11-25 开发补充：本机 HTML 正文预览

工具中心新增「本机 HTML 正文预览」，查看本机 HTML 的标题和正文摘录。Windows 隔离 Studio 已复核逐次文件确认、16 KiB 边界、撤权及重启后再次检查。 [使用范围与冻结包](../iterations/2026-11-25-local-html.md)

## 2026-11-25 开发补充：Agent 运行记录检查

工具中心新增「Agent 运行记录检查」，查看单份已确认 JSON 的状态、运行时间和用量。Windows 隔离 Studio 已复核逐次文件确认、64 KiB 边界、撤权及重启后再次检查。 [使用范围与冻结包](../iterations/2026-11-25-agent-record.md)

## 2026-11-25 开发补充：公式计算器

工具中心新增「公式计算器」，支持精确分数、复数、组合、位运算和单位换算。Windows 隔离 Studio 已复核实际求值、精确结果和失败提示，并验证重启保持。 [使用范围与冻结包](../iterations/2026-11-25-expression-calculator.md)

## 2026-11-25 开发补充：非线性方程求根

工具中心新增「非线性方程求根」，支持区间二分、弧度或角度及显式常量。Windows 隔离 Studio 已复核实际求值、收敛和失败提示，并验证重启保持。 [使用范围与冻结包](../iterations/2026-11-25-root-solver.md)

## 2026-11-25 开发补充：数值统计

工具中心新增总和、均值、中位数、总体和样本方差及标准差。Windows 隔离 Studio 已验证七个入口、长分数排序、样本数量约束及重启保持。[使用范围与冻结包](../iterations/2026-11-25-numeric-statistics.md)

## 2026-11-25 开发补充：矩阵计算

工具中心新增矩阵加减、乘法、转置、行列式、求逆与多右端方程求解。粘贴以 Tab 和换行分隔的矩阵，支持精确分数和可选近似计算。Windows 隔离 Studio 已核对七个入口、错误处理和重启保持。[使用范围与冻结包](../iterations/2026-11-25-matrix-calculator.md)

## 2026-11-25 开发补充：日期与工作日

工具中心新增「日期差」「日期加减」「工作日计数」和「工作日加减」。支持公历 0001–9999 年，工作日按周一至周五计算。Windows 隔离 Studio 已核对四个入口和跨年、月末、端点及正反向边界。[运行步骤和冻结包](../iterations/2026-11-25-date-calculator.md)

## 2026-11-25 开发补充：知识源文件预检

在工具中心确认共享一个文件夹的一层名称，按独立版格式和排除规则统计候选文件，最多 64 个目录项。Windows 隔离 Studio 已验证实际目录枚举、默认和自定义规则以及撤权。文件内容和目录结构保持原样。[运行步骤和冻结包](../iterations/2026-11-25-knowledge-source-preflight.md)

## 2026-11-25 开发补充：批量改名预览

从工具中心选择文件夹并确认共享一层名称。可预览字面替换、前后缀和目标冲突，最多 64 个目录项。Windows 隔离 Studio 已核对未变化、仅大小写、重复、同层文件夹占用及撤权。目录内容和名称保持原样。[运行步骤和冻结包](../iterations/2026-11-25-batch-rename-preview.md)

## 2026-11-25 开发补充：文本流程配方检查

从工具中心确认一份最多 64 KiB 的本机配方 JSON，检查原生格式 1–4 下最多 16 步的动作、材料衔接、影响和副输出。真实 Windows Studio 已验证正常读取、撤权和坏配方拒绝。[运行步骤和冻结包](../iterations/2026-11-25-flow-recipe-inspection.md)

## 2026-11-25 开发补充：ICS 日程预览

工具中心可在确认后打开不超过 16 KiB 的本机 ICS 文件，预览日程原始时间、时区、重复规则和例外提示。Windows 隔离 Studio 已验证安装、执行及撤权。[运行步骤和冻结包](../iterations/2026-11-25-ics-preview.md)

## 2026-11-25 开发补充：DOCX 正文分块预览

在工具中心确认一份本机 DOCX 后，可查看按段落编号的正文分块和摘要。源文件及正文 XML 各限 128 KiB。已完成实际 Windows Studio 工具入口、授权、边界及撤权验证。[运行步骤和冻结包](../iterations/2026-11-25-docx-chunk-preview.md)

## 2026-11-25 开发补充：提取 PDF 单页文本

从工具中心搜索「提取 PDF 单页文本」。确认一份最多 128 KiB、32 页的本机 PDF，输入页码并执行，结果显示该页嵌入文本或无文本原因。Windows 隔离 Studio 已核对文件确认、准确指定页及撤权。[运行步骤和冻结包](../iterations/2026-11-25-pdf-page-text.md)

0.1.1 可预览并确认另存完整单页嵌入文本为 UTF-8 TXT。Windows 已核对取消、保存后的原始字节、原件保持及无文本或截断页无保存资源。

## 2026-11-25 开发补充：本机日志筛选

审核并启用独立 Log Viewer 0.1.0 候选 02 后，在工具中心搜索「本机日志筛选」。确认一份 16 KiB 以内的本机 UTF-8 日志，按级别和关键词筛选多行事件。Windows 隔离 Studio 已核对安装、执行、撤销和无效编码处理。另可启用 0.2.0 候选 01，在用户确认后从最多 32 MiB 的日志显示末尾 16 KiB 内的分析结果和准确字节范围。 [运行步骤和冻结包](../iterations/2026-11-25-local-log-filter.md)

## 2026-11-25 开发补充：单张图片裁剪

审核并启用独立 Image Crop 0.1.0 候选后，在工具中心按像素裁剪一张本机静态 PNG、JPEG 或 WebP。确认提供文件并手动执行后，可预览无损 PNG，或按现有确认流程另存新文件。原件和同名目标保留。见[资源边界和 Windows 验收](../iterations/2026-11-25-image-crop.md)。确认本机静态 PNG 后也可预览原图、拖动并明确应用选区，复核像素数值后手动执行。超出预览范围和其他图片格式继续使用数值输入。标注等余项见 [#29](https://github.com/ax2/zicode-studio-desktop/issues/29)。

静态 WebP 同样可预览原图并应用选区。带 Exif 或 XMP 元数据的静态 WebP 也可拖选裁剪，预览副本使用与 Worker 一致的原始像素方向。原文件继续作为执行输入。见[WebP 可视选区](../iterations/2026-11-25-image-crop.md)。

## 2026-11-24 开发补充：JSON Schema 离线校验

在插件管理中审核并启用独立 JSON Schema 0.1.0 候选 01 后，可在工具中心搜索「JSON Schema 校验」。分别粘贴或导入 UTF-8 JSON 实例和根 Schema（各 8 KiB），点击「执行工具」。通过 Schema 的 `$schema` 声明选择 Draft 4、6、7，未声明时按 Draft 7。可用当前文档内部引用。数据不符合规则时，报告会给出脱敏错误和 JSON Pointer 路径，最多 100 项，长路径提前截断。

冻结目录共 8 文件，目录索引 SHA256 为 `fef0307f2f77922d1362e9bd9d1fcff5583ff45f9b2a7c713d564db06f3953c4`，WASI 为 2,000,104 字节，保持原有 2 MiB 模块、48 KiB 传输、10M fuel 和 64 MiB 内存预算。生产 Windows Worker 的 23 个固定用例覆盖标准版本、非法元模式、文档内递归、正则、输入边界、100 项和长路径截断。插件无网络、文件或模型权限。2019-09 和 2020-12 明确拒绝，原 Worker fuel 实测失败保留。目录内外部引用、更大输入、系统文件对话框及日常配置分发由 [#29](https://github.com/ax2/zicode-studio-desktop/issues/29) 继续跟踪。独立版仍保留其五个标准版本和原文件范围。

同一冻结包在隔离 Windows Host 中通过逐文件收据校验、启用、正常工具目录搜索和详情加载。成功及预期拒绝共 10 次真实 Worker 调用。2,000 字符键的错误报告截断后，完整 JSON 结果为 6,329 字节。React 表单以同一冻结清单加载，用户手动执行并收到真实 Worker 的脱敏路径。提供方源码 `489ade047c6e62e5ae1d1685547a081436aff272`，提供方 main 合并提交 `1475585d3cd0349e3cc6bd28ac3411808fdc3a82`。[提供方 PR #6](https://github.com/ax2/zi-devtools/pull/6)

2026-11-25 的接续验收加入两个独立选择入口。每次导入仅更新对应草稿，可撤销最近一次，保留另外一侧及原始文件。选择取消、无效 UTF-8 和超过 8 KiB 不会覆盖已有输入。1180px 英文浅色与 420px 中文深色均以同一冻结包调用生产 Windows Worker，用两个实际选择的文件通过 Draft 6 校验并核对原件。定向表单还实际验证 Draft 4 的行为、Draft 7 的文档内引用与 JSON Pointer 诊断，并拒绝同目录文件引用。

## 2026-11-25 开发补充：重复文件报告另存

「重复文件检查」可在只读扫描成功后选择「将 JSON 另存为…」。选址后明确确认创建一份新文件。报告保留本次相对路径、摘要、精确逻辑字节、部分覆盖和列表截断标记。源文件和已有同名目标保留。见[目录授权、报告范围与 Windows 验收](local-directory-duplicates-draft1.md)。

## 2026-11-24 开发补充：目录内容对比

目录内容对比支持确认后的两侧目录清点，核对相对路径、类型、大小和等长文件的内容。目录覆盖不足时，单侧观察在报告中保留为待核实。目录和原件全程只读。结果页可选择「将 CSV 另存为…」，选址后确认写入一份新文件，同名文件保留。CSV 的概要行保留覆盖状态、已列出的差异数量和单侧待核实数量。路径使用相对名称，看起来像表格公式的路径按文本导出。见[双目录确认与快照合同](local-directory-compare-draft1.md)。

## 2026-11-24 开发补充：目录空间分析

Studio 工具中心已接入独立 Disk Inspector 0.1.0 候选。对工作区内选定目录单独确认后，查看文件逻辑大小、文件及目录数量、直属子目录和大文件排行。隔离 Windows 已验证完整、Host 深度受限和 Worker 分析预算受限的实际报告，中英文界面均有部分结果提示。可选址并确认将本次报告另存为 UTF-8 JSON，保留覆盖原因、相对路径和精确大小。系统文件夹和另存窗口及日常安装分发见 [#29](https://github.com/ax2/zicode-studio-desktop/issues/29)。见[接口与验证](local-directory-usage-snapshot-draft1.md)。

## 2026-11-24 开发补充：结构化 JSON 对比的文件导入与另存

Compare 0.1.0 的「JSON 对比（数组按顺序）」和「JSON 对比（数组忽略顺序）」可分别导入两份 8 KiB 以内的 UTF-8 JSON 文件。导入保留另一侧和原件，可撤销上次导入，点击「执行工具」后才调用插件。选择「将 JSON 另存为…」后可选址、确认保存本次运行的原始 JSON 报告，同名文件保留。

冻结 Compare 候选 02 和生产 Windows Worker 验证了实际 JSON Pointer 转义、相邻的 u64 数值、i64 最小值、相同文档、数组重排和重复元素。Windows Host 逐字节回读了六份报告，并核对拒绝、取消和撤权。大文件仍可使用[专用 JSON 文件工具](json-file-compare.md)。系统文件窗口和其余源工具范围由 [#28](https://github.com/ax2/zicode-studio-desktop/issues/28) 跟踪。

## 2026-11-25 开发补充：SQL 文件导入与结果下载

「SQL 格式化」可选取 8 KiB 以内的本机 UTF-8 SQL 文件，可撤销，保留原文件及原始换行。手动执行成功后，点击「下载格式化 SQL」获得一份独立的 UTF-8 `.sql` 文件。修改输入后需要重新执行。见[使用范围及 Windows 验收](../iterations/2026-11-25-sql-file.md)。

Text 0.4.2 候选 01 另提供五种方言、缩进和关键字大小写。当前 Windows 隔离 Studio 已通过 10 个实际工具中心用例，密集语句的预算限制仍由 #28 跟踪。见[方言与排版验收](../iterations/2026-11-25-sql-file.md#text-042-方言与排版)。

Text 0.4.3 候选 01 在现有 Worker 预算通过五种方言的 9 组 8 KiB 密集短句。已从 Windows 隔离 Studio 的正常工具入口核对旧包失败、新包成功和结果限额。见[密集短句验收](../iterations/2026-11-25-sql-file.md#text-043-密集短句)。

Text 0.4.4 候选 01 可为已确定超出结果上限的深层 SQL 提前提示。Windows 隔离 Studio 已核对 0.4.3 与 0.4.4 的 SQL、Base64 文件入口及 48 KiB 结果边界。见[输出上限验收](../iterations/2026-11-25-sql-file.md#text-044-输出上限)。

## 2026-11-25 开发补充：YAML 与 JSON 文件转换

两种转换均可从本机导入 8 KiB 以内的 UTF-8 文件并撤销。手动执行成功后，可下载当前完整结果，保留原件。冻结 Inspect 0.1.2 候选在生产 Windows Worker 通过两个方向的精确整数和中文样例。见[范围与验收](../iterations/2026-11-25-yaml-file-workflow.md)。

## 2026-11-25 开发补充：Base64 文本文件编解码

Base64 编码和解码均可显式导入 8 KiB 内的 UTF-8 文件并撤销，成功后下载完整 `.base64` 或 `.txt`。编码保留 BOM 和原换行，解码导入支持折行，Worker 继续严格检查 Base64 和 UTF-8。已用生产 Windows Worker 实测完整文件往返。见[范围与验收](../iterations/2026-11-25-base64-file-workflow.md)。

## 2026-11-25 开发补充：Unicode 文件检查与规范化

Unicode 码点、NFC 和 NFKC 支持导入 8 KiB 内 UTF-8 文件。保留 BOM 和准确字节偏移，可下载完整码点 JSON 或规范化 TXT。实测 48 KiB 报告超限时保留输入。见[范围与验收](../iterations/2026-11-25-unicode-tool-files.md)。

## 2026-11-25 开发补充：Java 与 Python 堆栈日志文件

「Java 异常链」和「Django / Python 堆栈」可导入 8 KiB 内 UTF-8 日志并撤销，手动执行成功后下载本次完整 JSON。已用冻结 Trace 0.1.1 与生产 Windows Worker 验证异常链、完整报告和 48 KiB 输出保护。见[范围与验收](../iterations/2026-11-25-trace-log-files.md)。

「Spring 配置对比」可在两侧分别导入 8 KiB 内 UTF-8 JSON 或 YAML，撤销选取并手动执行，成功后可下载完整 JSON 或确认保存到 Studio。见[范围与验收](../iterations/2026-11-25-spring-config-files.md)。

## 2026-11-25 开发补充：HTML 实体文件转义与还原

HTML 转义和还原均可导入 8 KiB 内 UTF-8 文件，手动执行成功后下载当前完整 TXT。两种窗口已用生产 Windows Worker 验证五种实体、原文件保留和完整扩展输出。见[范围与验收](../iterations/2026-11-25-html-entity-files.md)。

## 2026-11-25 开发补充：URL 拆解文件和 JSON 报告

「URL 拆解」可导入 8 KiB 内、含一行 URL 的 UTF-8 文件并撤销。手动执行后可下载完整 JSON，保留重复查询参数及顺序。见[范围与 Windows 验收](../iterations/2026-11-25-url-details-files.md)。

## 2026-11-25 开发补充：UTF-8 与 Hex 文件转换

两个方向均可导入 8 KiB 内的本机文件并撤销，成功后下载当前完整 TXT。实际 Windows Worker 验证了字节往返、两方向输入上限和 24,575 字节的完整编码结果。见[范围与验收](../iterations/2026-11-25-hex-text-files.md)。

## 2026-11-25 开发补充：JSON 字符串文件转义与还原

两种模式均可导入 8 KiB 内 UTF-8 文件并撤销，手动执行成功后下载当前完整的 `.json` 字符串字面量或还原的 `.txt`。正常工具中心和生产 Windows Worker 已通过文件往返及原件回读。见[范围与验收](../iterations/2026-11-25-json-string-files.md)。

## 2026-11-25 开发补充：文本统计文件和报告

「文本统计」可导入 8 KiB 内 UTF-8 文件并撤销，执行后下载完整 TXT。真实 Windows Worker 验证含中文、Unicode 组合字符、CRLF、空文件和 8 KiB 边界。见[范围与验收](../iterations/2026-11-25-text-statistics-files.md)。

## 2026-11-25 开发补充：文本行整理导入与下载

稳定去重、升降序、去空行和去首尾空白均可选择 8 KiB 内 UTF-8 文本文件并撤销导入。手动执行成功后可下载本次完整 TXT，原件保留。生产 Windows Worker 和正常工具中心已验证全部五模式。见[范围与验收](../iterations/2026-11-25-line-tool-files.md)。

## 2026-11-24 开发补充：文本差异文件导入与报告另存

「文本差异对比」可分别导入原文和修改后的本机文件。每侧接受 8 KiB 以内的 UTF-8 内容，不要求特定后缀。可导入空文件，UTF-8 BOM 作为编码标记处理，保留文本空格和换行。取消选择或读取失败时保留草稿，导入只替换选定的一侧，可撤销上次导入。点击「执行工具」后才调用插件，原文件保持原样。

执行成功后可选择「将差异报告另存为文本…」，选址并确认保存该次运行的完整 UTF-8 字节。文件后缀为 `.txt`，同名文件保留。两份内容相同或均为空时也可保存报告。

使用冻结 Compare 0.1.0 候选 02 和生产 Windows Worker 核对实际差异。React 从文件选择事件提交两侧内容，真实 Host 核对中文、CRLF、尾部空格、空文件、末尾缺少换行和 8 KiB 边界，并逐字节回读四份报告。系统文件窗口和更大文件由 [#28](https://github.com/ax2/zicode-studio-desktop/issues/28) 继续跟踪。下方清点仍是历史验收记录。

## 2026-11-25 开发补充：两表合并独立格式

四种「独立格式」操作可在两侧分别导入 CSV、TSV 或 JSON，每侧最多 8 KiB。实际 Windows 验证了独立解析、类型关联、精确整数、预览和确认另存。可将当前结果用作左表或右表的 JSON 草稿，并撤销上次应用。见[独立格式范围及收据](../iterations/2026-11-24-csv-merge-file-input.md)。

## 2026-11-24 开发补充：CSV 合并的左右表导入

四种合并操作均可选择 8 KiB 以内的同格式 UTF-8 CSV、TSV 或 JSON 文件作为左右表，保留已有设置，并撤销最近一次导入。执行后可查看统计和精确分页表格，并确认另存 CSV 或列式 JSON。开发范围见 [Windows Worker 验收](../iterations/2026-11-24-csv-merge-file-input.md)。

## 2026-11-24 开发补充：JSON 路径查询文件导入与另存

「JSON 路径查询」可导入 8 KiB 内的 UTF-8 JSON 文件。导入后保留现有路径表达式，可撤销回到原草稿，由用户手动执行。支持 UTF-8 BOM，原文件保留。查询成功后可选址并确认，将该次查询的原始 JSON 数组另存为新文件。无匹配时可保存空数组，已有同名文件保留。

使用已核验的冻结 Compare 0.1.0 候选 02 与生产 Windows Worker 验证。覆盖中文字段和通配符、完整整数文本、无匹配结果、无效查询和无效 JSON。真实 Windows Host/Worker 逐字节回读了有匹配与空数组的两个 JSON 文件。检查了取消、未确认、作用域变化、重复提交、撤权和同名保护。报告另存沿用 48 KiB 结构化结果上限。系统文件窗口和更大输入仍由 [#28](https://github.com/ax2/zicode-studio-desktop/issues/28) 跟踪。

## 2026-11-24 开发补充：数据工作台文件导入与另存

「表格转 JSON」「表格转 CSV」和「表格筛选与排序」都可导入 8 KiB 内的 UTF-8 CSV、TSV 或 JSON。文件后缀设置输入格式，筛选、排序方向和输出选项沿用当前草稿。可撤销导入，确认草稿后手动执行。成功后选择对应格式的「另存为…」，选定位置并确认，保存该次运行生成的 CSV、TSV 或 JSON 表格，同名文件保留。

冻结 Compute 0.2.0 候选 01 在生产 Windows Worker 上通过三个实际文件流程。CSV 转 JSON 核对中文值和带逗号字段，JSON 转 CSV 核对有符号 64 位两端及无符号最大值，TSV 筛选结果核对降序与分隔符。0.1.0 未提供这三个操作。真实 Windows Host/Worker 对转换的固定格式与筛选的三个输出格式共保存并逐字节回读五份结果，验证了格式与后缀、取消、未确认、重复提交、撤权和同名保护。沿用 48 KiB 结构化结果上限。系统文件窗口、更大输入与原生工作台其余范围由 [#28](https://github.com/ax2/zicode-studio-desktop/issues/28) 跟踪。

2026-11-25 接续补齐「应用到输入」。三个工作台入口在成功执行后可将同次结果写回当前草稿，只切换输入格式，筛选、排序及输出设置保留。一键撤销恢复原草稿；输入或工作区变化后旧结果不能应用。JSON 使用原列序的列式结构，保留空表和精确数字；CSV/TSV 使用原始导出文本。输入仍限 8 KiB，输出可继续查看或按原流程另存，应用不自动执行并且原文件保留。

同日补齐同一工具中心的表格草稿接力。在当前成功结果选择「发送为表格草稿…」，查看格式和大小，选择「表格转 JSON」或「表格转 CSV」并确认。接收端接到 8 KiB 内的原格式表格及输入格式，保留精确整数；复核当前目录、权限和两字段合同后开启一个可编辑标签。目标已有标签时保留原草稿。由用户在接收端手动执行，来源标签与原文件保留。生产 Windows Worker 实测筛选 JSON、CSV、TSV 后分别接力，1180px 英文浅色、420px 中文深色覆盖选择、取消和手动执行。系统文件窗口、持久实例、跨工作区与其他工具的通用接力继续见 #28。

同一工具中心切换标签时保留当前草稿。关闭时可选择「保留草稿并关闭」，重开同一工具时恢复正文与设置，操作结果随关闭清除。保留范围是当前工作区、连接和工具目录版本，对三个工作台入口各保留一份，退出当前工具中心会话后清除。「丢弃并关闭」会清除草稿。保存草稿全程只用会话内存，恢复后由用户手动执行。

同一工作台还可明确下载包含当前表格和设置的草稿 JSON。新会话在同一工具选择文件，经核对确认恢复，可撤销。原文本、精确整数和设置保持不变，恢复后由用户手动执行。见[草稿文件与 Windows 验收](../iterations/2026-11-25-workbench-draft-file.md)。

## 2026-11-24 开发补充：数据质量文件导入与报告另存

在 JSON、CSV 或 TSV 数据质量检查中选择「导入表格文件…」。每个入口接受相应后缀、8 KiB 以内的 UTF-8 文件。导入更新草稿，保留原件，可撤销。选项留空，按「执行工具」查看空值、空白、重复行和类型分布。选择「将 JSON 另存为…」，选址并确认后保存该次运行的原始 JSON 报告。同名文件保留。

Windows 使用生产 Worker（SHA-256 `1bf0adf0d8e3e8874eca61258ef133de9875dac87c0cbd76a83a45a2d7f2f1a3`），分别运行冻结 Compute 0.1.0 候选 02 与 0.2.0 候选 01。两版均通过三个格式的 React 文件选择事件、手动执行与真实结果校验。JSON 测试核对相邻的 64 位大整数仍能区分，CSV、TSV 核对中文列名与空白统计。另有错误后缀、取消选择、UTF-8 BOM 与撤销回归。两版另经真实 Windows Host/Worker 按三种能力完成 6 次另存并逐字节回读。检查了确认前禁止写入、取消、跨路由、重放、撤权和同名文件保护。报告沿用现有 48 KiB 结构化结果上限。系统文件窗口、更大输入和完整独立工具范围继续由 [#28](https://github.com/ax2/zicode-studio-desktop/issues/28) 跟踪。

## 2026-11-24 开发补充：数据列变换的表格预览

数据列变换执行成功后，在工具页分页查看完整返回表格和变更示例。原始输入保留，原始 JSON 和 CSV 结果仍可复制。转换失败时显示第一条无法转换的数据行与列名。见[表格预览验收](../iterations/2026-11-24-data-transform-preview.md)。可在确认应用后使用列式 JSON 继续工作，并撤销最近一次应用。Host 已捕获的 CSV 和列式 JSON 可选址、确认并另存为新文件，保留同名文件。可导入 8 KiB 以内的 UTF-8 CSV、TSV 或 JSON 文件并撤销导入。见[文件导入验收](../iterations/2026-11-24-data-transform-file-import.md)。系统文件窗口及更大输入由 [#28](https://github.com/ax2/zicode-studio-desktop/issues/28) 跟踪。

## 2026-11-24 开发补充：二维码 PNG 另存

二维码工具保留图像预览和下载，并加入「将 PNG 另存为…」。在 Windows 系统窗口选择新文件，再在 Studio 复核位置、类型和字节数并确认。Studio 保存独立 Compute 插件生成的 PNG 原始字节，支持对完整文件回读校验，已有同名文件保持原样。见[二维码另存验收](../iterations/2026-11-24-qr-png-export.md)。也可导入 2 KiB 内 UTF-8 原文并撤销，保留 BOM 和原换行。需手动执行。两版已验证短文本输出，2048 字节夹具达到现有运算预算，保留草稿。范围继续见 [#28](https://github.com/ax2/zicode-studio-desktop/issues/28)，安装清点沿用以下历史记录。

## 2026-11-23 开发补充：Spring Actuator 真实服务

Windows 隔离 Studio Host 用冻结 Spring Actuator 0.1.1 候选联调真实 Spring Boot 3.5.11。合成回归与真实服务用例 2/2 通过。服务日志仅记录 4 次确认后的 GET，分别返回健康 `UP`、应用信息、JVM 指标列表和健康 `503/DOWN`，没有 Cookie 或 Authorization。未授权、拒绝确认、确认凭据重放均未触发额外请求。首次失败源于测试误判内容协商，Host 明确请求 `application/json`，修正断言后通过。此回执覆盖本机无认证只读服务和 Host 确认接口，原生 View 操作、远端认证、后台任务、报告导出和 Pi 集成仍属剩余范围。日常安装矩阵继续沿用此前的实测记录。见[复现步骤](https://github.com/ax2/zicode-studio-desktop/blob/ceded471cec33bd46493e7fa8cdd85d0b20fb79b/tests/spring-actuator-conformance/README.md)。

## 2026-11-18 开发补充：JSON 文件格式化、压缩和校验

独立开发候选补齐已映射 JSON 工具的文件入口：显式确认 UTF-8 文件后执行格式化、压缩或严格校验，原文件不改，完整结果需另行确认保存。输入1 MiB、输出8 MiB、64层；重复键和不能精确往返的数字为策略拒绝，与语法错误区分。合同及独立候选见[JSON文件工具](json-file-transform.md)，当前证据见[验收记录](../iterations/2026-11-18-json-file-transform.md)。这是后续集成分支的隔离验证，不修改下方2026-10-30日常安装清点或宣称154项全量交付完成。

# 2026-10-30 当前 Windows：校验清单生成、核对与安全另存

23包、103能力+7 View；154源=6完整、51部分、97无映射。新增实际文件摘要生成SHA256SUMS、系统选址及明确确认后无覆盖另存；同时修复Windows某些文件名长度下的另存失败/错误尾缀。1–4文件、清单32KiB，完整目录批量和真实缺失定位仍待。见[本批证据与边界](../iterations/2026-10-30-checksum-manifest.md)。

# 2026-10-30 文件摘要隔离候选

文件摘要专用资源策略及候选02已在独立Windows资料库验证至单项或四项合计32 MiB、取消与授权撤销；结果界面可读。**现已安装到用户当前配置，计为部分映射，不计完整源工具。** 64文件、物理文件身份/进度及接力仍待，见[候选证据与边界](../iterations/2026-10-30-files-profile-candidate.md)。

# 2026-10-30 当前 Windows：图片元数据报告另存

检查或清理后的独立JSON报告可明确确认保存到项目或自选新位置；真实Windows项目保存/下载、系统窗口另存、取消、源授权撤销及原数据保留通过。原生图片实例和备忘录接力仍待，保持部分源范围。21包、100能力+7View；154源=6完整+49部分+99无映射。见[本批证据](../iterations/2026-10-30-image-report-export.md)。

# 2026-10-30 当前 Windows：图片元数据报告内容修正（先前阶段）

图片检查/清理的“查看原始报告”可全选完整独立报告JSON，内容直接对应实际Worker报告，语言切换保留选区；错误仍显示原始响应。真实Windows检查/清理、窄窗、语言和原数据保留通过。独立报告另存/备忘录接力和图片实例接力仍待，计数保持21包、100能力+7View；154源=6完整+49部分+99无映射。见[本次证据](../iterations/2026-10-30-image-report-standalone.md)。

# 2026-10-30 当前 Windows：自选位置导出与 Markdown 完整源范围（先前阶段）

工具输出新增“预览保存 → 选择其他位置…”：真实系统保存窗口、单独确认、完整文件校验，拒绝覆盖；取消/撤权不写入。10486640字节HTML项目外中文路径实测通过，原3篇笔记和32文件保留。结合既有42向量、编辑副本、完整输入/结构阅读和HTML源码，Markdown在当前Windows手工目标完整接受。21包、100能力+7View；154源=6完整+49部分+99无映射。见[完整交付与源范围审计](../iterations/2026-10-30-native-resource-export.md)。

# 2026-10-30 Markdown 编辑副本交付（以下为先前阶段）

插件0.1.1候选02、源工具1.0.2已启用；42真实Worker向量和实际Windows文件载入编辑、保留/替换/取消/撤权、完整2MiB载入后编辑执行通过。21包、100能力+7View及154源=5完整+50部分+99无映射不变。Markdown仅余自选导出文件名/路径，仍计部分源范围。原3篇笔记及32原文件完整保留，无定时任务。见[编辑副本范围与证据](../iterations/2026-10-30-markdown-editable-copy.md)。

# 2026-10-30 Markdown 基础交付（以下为先前阶段）

21包、100能力+7View；154源=5完整+50部分+99无映射。Markdown候选01已安装启用，真实粘贴/文件、完整2MiB输入/20万事件阅读、10486640字节HTML明确另存与校验下载通过。仍需文件载入可编辑草稿和自选导出路径，不计完整源接受。原笔记及32文件保持不变，无定时任务。见[实际范围与证据](../iterations/2026-10-30-markdown-windows-delivery.md)。

# 2026-10-30 Markdown 候选推进（以下为先前阶段）

独立Markdown0.1.0候选01已冻结接收，33个真实Worker/原生完整HTML对照及隔离Host的10MiB HTML确认保存、校验下载和权限/取消检查通过。当前Windows易读预览与实际界面交付仍待，**现有20包、99能力+7View、154源=5完整+49部分+100无映射均不增加**。见[本批范围和剩余工作](../iterations/2026-10-30-markdown-resource-candidate.md)。

# 2026-10-29 图片元数据本机交付

20包、99项能力操作+7View；154源工具=5完整+49部分+100无映射。新增图片检查/清理，41真实Worker向量、约48MB完整图片的Host确认保存/校验下载与实际Windows界面通过。原生实例接力和报告工作流不计完整迁移。见[本批范围和证据](../iterations/2026-10-29-windows-devtools-image-metadata.md)与[当前154行矩阵](devtools-windows-current.json)。下方保留历史里程碑。

# 2026-10-27 正则匹配明细与捕获组交付

正则插件0.2.0已在当前Windows实测；84原生/Worker向量、37项唯一Host场景、8界面路径、707 Windows测试通过。同预算保留完整2MiB匹配/捕获文本，支持复核后显式替换。仍19包97能力+7View、154源=5完整+48部分+101无映射。见[证据与剩余范围](../iterations/2026-10-27-windows-devtools-regex-review.md)，下方为历史里程碑。

# 2026-10-27 正则替换本机交付

19包、97能力+7View；154源=5完整+48部分+101无映射，总映射53。新增正则替换粘贴/双文件入口和2MiB完整结果预览；42真实Worker向量、11 Host成功例与14集成检查、6实际界面路径通过。复杂4096通配符仍预算不足，保持部分范围。见[本批范围和证据](../iterations/2026-10-27-windows-devtools-regex-replace.md)与[当前154行矩阵](devtools-windows-current.json)。下方保留历史里程碑。

# 2026-10-27 三项完整原域核验及颜色目录修复

当前仍18包96能力+7View；154源工具=5完整（UUID、random、number、color、cidr）+47部分+102无映射，总映射52。Inspect0.1.3纠正HEX输入方向说明，算法/View与旧包相同；316原生/实际WASI独立预期、340真实Host和14次表单执行通过。见[逐源完整范围与限制](../iterations/2026-10-27-windows-devtools-finite-tools.md)和[最新154行矩阵](devtools-windows-current.json)。下方为保留的历史里程碑。

# 最新 Windows 导入进展：随机字符串完整源范围接受

18包96能力+7View；154源工具=完整接受2（UUID、random）+部分映射50+无映射102。随机工具保留两模式/原长度数量字符集/u64范围，80项真实Host与11次真实UI通过，最大生成完整显示，64KiB附加保存限制单独记录。见[本批范围和证据](../iterations/2026-10-27-windows-devtools-random.md)与[当前154行矩阵](devtools-windows-current.json)。下方保留历史里程碑，不能代替当前状态。

# 最新 Windows 导入进展：UUID完整源范围接受

UUIDv4独立插件0.1.0通过当前Windows Studio完整源范围审计：19个真实原生/WASI/Python固定格式向量、32实际Host生成/7前置拒绝、4集成及6次真实界面执行，安全随机源路径与失败行为均核对。17包94能力+7View。154源工具现为**完整接受1（UUID）、部分映射50、无映射103**，总映射51；其余工具仍按实际子范围记。签名/其他OS不作为本机门槛。见[本批记录](../iterations/2026-10-26-windows-devtools-uuid.md)、[当前完整154行矩阵](devtools-windows-current.json)。下方保留历史里程碑。

# 最新 Windows 导入进展：时区工作台专用界面

Timezone升级0.2.0，公开SDK专用时区列表/结果表格、明确较早/较晚选择，原WASM不变；修复外部主View的空侧栏及窄窗抽屉。46项真实Host、4集成、14界面行为及当前Windows真实SDK12次调用通过。16包93能力+7个View定位，50/154源ID部分映射、104未映射；不增加完整工具接受。详见[本批记录](../iterations/2026-10-26-timezone-workbench.md)。下方保留历史里程碑。

# 最新 Windows 导入进展：时区工作台

16包启用、93项能力操作、6项View定位。新增Timezone 0.1.0候选01：最多8个目的时区转换、本地时间有效性检查，明确选择重复时刻较早/较晚，保留历史秒偏移。46项真实Host（36Worker/10前置拒绝）、4集成及实际表单通过。50/154源ID部分映射、104未映射，不表示50个完整工具通过。详见[本批记录](../iterations/2026-10-26-windows-devtools-timezone.md)。下方保留历史里程碑。

# 最新 Windows 导入进展：时间戳双向转换

15包启用、91项能力操作、6项View定位。新增独立Timestamp 0.1.0候选01，两项双向转换明确IANA时区；共享核心修复显示格式反向读取与历史秒级偏移。51项真实Host检查（46Worker/5前置拒绝）、4集成及实际表单错误恢复通过，保持原预算。49/154源ID有部分映射、105未映射，不表示49个完整工具通过。详见[本批记录](../iterations/2026-10-26-windows-devtools-timestamp.md)。下方保留历史里程碑。

# 最新 Windows 导入进展：Cron 运行时间预览

14包启用、89项能力操作、6项View定位。新增独立Cron 0.1.0候选02，明确参考时间，复用原生数字五字段/列表/范围/步长/固定偏移算法。42项真实Host检查（38实际Worker与4前置拒绝）、4集成及真实表单正反例通过，保持原预算，只预览时间。48/154源ID有部分映射、106未映射；不表示48个完整工具通过。详见[本批记录](../iterations/2026-10-26-windows-devtools-cron.md)。下方保留历史里程碑。

# 最新 Windows 导入进展：文件编码资源工具

13包启用、88项能力操作、6项View定位。新增Encoding 0.1.0的编码检测/转UTF-8两个资源入口，真实Host/Worker32例与8项集成检查、实际文件选择/确认/预览/另存通过；当前输入上限128 KiB，原文件不变。通用结果区已修正保存成功后仍写“未保存”的提示。47/154源ID有部分映射、107未映射，不等于47个完整工具通过；原生8 MiB与其他目标编码继续跟进。详见[本批记录](../iterations/2026-10-26-windows-devtools-encoding.md)。下方保留历史里程碑，不应把较早的“JSON暂不启用”或0/154严格完整统计当作当前本机可用状态。

# 最新 Windows 导入进展：表格工作台

12包启用、86项能力操作、6项View定位；Compute 0.2.0新增表格转换/筛选排序3操作，54例（新增31+原23回归）和6集成检查通过，真实前端通过。46/154源ID有部分映射，108未映射；不是完整工具数。详见 docs/iterations/2026-10-23-windows-devtools-tables.md。

# 最新 Windows 导入进展：剩余7项纯计算工具

12包启用，83项能力操作、6项View定位；新增Compute 0.1.0候选02覆盖7项源工具、23个操作，真实Host/Worker 69正反例与6项集成检查通过。剩余无映射纯计算候选0；45/154个源ID有部分映射，不等于完整工具范围全部验收。详见 docs/iterations/2026-10-23-windows-devtools-compute.md。

# Zi DevTools 全部工具插件接入目标

## 2026-10-23 当前 Windows 扩展交付

当前隔离配置已安装启用 **11 包，60 项按插件身份区分的能力操作与 6 项 View 定位操作**。用户后续已明确授权 JSON Object：对象计算、捕获与确认接力通过；此前“暂不启用”的记录仅为历史决定。Spring Actuator 已通过本轮合成本机服务的 health/info/metrics 实际 GET 及逐次确认门。模型辅助入口已导入，但当前配置无可用模型，生成仍未验证。

新增独立 Compare 0.1.0 候选复用提供方共享 Rust 算法，交付 JSON 路径、有序/无序 JSON 对比、正则匹配和文本差异五项操作。原生契约测试2项、WASI构建及选定包严格静态检查通过；当前应用 Host/生产 Worker 50 个固定正反例和4项集成检查通过。包内225个向量未全量执行，不外推为完整输入范围。正常启动脚本重启后11包仍启用，临时调试接口已关闭。

逐项账本覆盖154源工具ID，38个有部分操作映射、116个尚无映射；不表示38个完整工具已接受。用户要求北京时间10月23日02:00前不结束，夜间自动权限审查长时间挂起最终超时，收尾验证和汇报因此延迟；等待不计作开发进展。过程、限制与全部剩余项见[本轮记录](../iterations/2026-10-23-windows-devtools-expanded.md)及D:\work\logs\zicode-local-setup\devtools-expanded-2026-10-23。下文保留历史里程碑。

## 2026-10-22 Windows 资源插件本地交付

用户继续授权恢复并导入图片缩放与 URL 文本资源插件，签名、其他平台和人工原生界面操作不阻挡本次本机可用验收。图片缩放 0.2.0 与 URL 文本资源 0.1.1 已导入当前 D:\work Studio 隔离配置，授予 resource.read 并启用；两包安装字节与冻结收据匹配。真实 Host/生产 Worker/WASI 的 **29 项检查通过**，涵盖 PNG/JPEG/WebP 3×3 转换与缩放读回、URL 精确编码及 8192 字节边界、资源确认/转交/撤权/禁用恢复、图片保存原字节和执行前取消后的迟到请求拒绝。未扩大资源限额或修改冻结候选。

普通启动脚本重启后 **7 包全部保持启用，累计 53 项按插件身份区分的操作**；URL 两版虽使用同一能力字符串，但属于不同插件，已实际验证同时可用。临时调试接口关闭。两资源包不声明 Pi 工具，未声称模型调用、完整图片工作流、最大规模性能或跨平台验收。详细范围和证据见[资源插件交付记录](../iterations/2026-10-22-windows-devtools-resources.md)。下文保留此前里程碑及历史严格完整验收数字。

## 2026-10-22 Windows 本地可用交付

按用户最新要求，本机可用验收不以 computer use 操作原生界面、正式签名或其他平台验证为门槛。当前 D:\work 本地 Studio 的隔离配置已安装并启用 Text 0.4.1、Inspect 0.1.2、Transforms 0.1.1、Trace 0.1.1、Diagnostics 0.1.4，共 **5 包、51 项操作**。实际运行 Host/生产 Worker/WASI 的 **328 个用例和 25 项目录及调用边界检查通过**，安装副本与提供方收据匹配，日常启动脚本重启后仍保留启用状态。Pi 注册权限已授予，本轮没有模型请求；诊断样例验证输出报告结构，未声称完整诊断算法或全部源工具范围已验收。

这是当前 Windows 本地可用里程碑；下文 0/154 属于此前严格完整交付标准的历史记录，不应被读作本机没有可用工具。JSON Object 保持暂不启用，其他候选和 154 项全量迁移继续逐项跟进。过程、范围和证据见[本地交付记录](../iterations/2026-10-22-windows-devtools-local.md)。

2026-10-18 Transforms 0.1.1 续验：冻结 804 文件候选在当前 Windows Debug 的真实 Pi/Broker/Host/Worker 中完成 23/23 项能力的精确文本样例与十阶段权限生命周期；本地 CI 格式收据门槛通过。原生界面、正式签名、完整输入范围与四系统 CI 仍待，完整接受仍 **0/154**。见[Transforms 阶段记录](../iterations/2026-10-18-transforms-011-studio.md)。

2026-10-18 Trace 0.1.1 续验：Studio 将冻结 352 文件候选在当前 Windows Debug 的真实 Pi/Broker/Host/Worker 中执行 Java、Django/Python 两项精确文本样例及十阶段权限生命周期；本地结构化收据门槛通过。原生界面、正式签名、完整输入范围和四系统 CI 仍待，完整接受仍 **0/154**。见[Trace 阶段记录](../iterations/2026-10-18-trace-011-studio.md)。

2026-10-18 Text 0.4.1 续验：冻结 112 文件候选在当前 Windows Debug 的真实 Pi/Broker/Host/Worker 中完成七项精确文本输出、无效输入恢复及十阶段权限生命周期；独立 Inspect 对照插件保持可运行，开发平台检查加入结构化收据门槛。本地测试与门槛校验通过，原生界面、正式签名及四系统 CI 仍待；完整接受仍 **0/154**。见[Text 阶段记录](../iterations/2026-10-18-text-041-studio.md)。

2026-10-18 Inspect 0.1.2 续验：Studio 对冻结 616 文件候选完成当前 Windows Debug 的真实 Host/Worker 8 项精确输出及内嵌 Pi/Broker 10 阶段权限生命周期（发现、按需加载、执行、撤销、禁用、卸载和重新授权）。开发平台检查增加对应两个必过步骤；本地门槛专项通过，四系统 CI 与原生界面仍待。候选未签名，完整接受仍 **0/154**。见[Inspect 0.1.2 阶段记录](../iterations/2026-10-18-inspect-012-studio.md)。

2026-10-18 新版全目录接收：Studio 冻结 `ba45d264d48bf094` 修订，154 个源 ID 中 34 个有十包候选操作映射，120 个仍无映射；十包本地字节和清单对账 10/10 通过，共声明 55 项 capability 与 6 项 View 操作。新增 Image Resize 0.2.0 只覆盖 `image-workflow` 的缩放子功能。完整[154 项逐项缺口](devtools-catalog-revision-gaps-devtools-catalog-2026-10-18-ba45d264d48bf094.md)和[接收记录](../iterations/2026-10-18-devtools-catalog-ba45-intake.md)已同步；签名、原生完整流程与全部源工具功能仍待，完整接受 **0/154**。JSON Object 按用户决定保持禁用。

同日 View 候选续进：Agent Assist 与 Spring Actuator 两份独立 0.1.3 未签名候选逐文件收据匹配；隔离 Host HTTP 显式发现 2/4 项 View 操作，开发平台检查纳入收据门槛。这些 View 定位入口不是可调用 capability，原生 Studio 定位仍待验。见[View 阶段记录](../iterations/2026-10-18-view-operation-navigation.md)。

接收方进一步以两份冻结 0.1.3 页面执行 6/6 专项：Studio 沙箱 iframe 和六个操作 ID 均有独立 View 消息，当前 `sandboxBridge` 与提供方页面脚本在隔离 DOM 内完成 `openViewOperationResult=opened` 回执，且定位不自动触发模型或 HTTP 请求。原生 Tauri WebView 安装、启用、授权和点击仍待验，完整接受仍 **0/154**。

该 6 项专项现被列入四系统共用开发平台检查脚本的独立非建议级门槛；本机门槛定义和页面专项 15/15 通过。其他系统 CI 与原生 WebView 仍需各自的运行证据，见[View 阶段记录](../iterations/2026-10-18-view-operation-navigation.md)。

同日 Image Resize 0.2.0 续验：冻结 11 文件包通过收据核验，并在当前 Windows Debug Worker 的真实隔离 Host/WASI 流程中完成缩放、派生输出、显式确认跨插件接力、内建检查和失败后恢复；旧 0.1.1 回归亦通过。开发平台检查现要求该 0.2.0 用例，其他系统 CI 结果、原生界面、正式签名和完整 `image-workflow` 仍待。四个本轮失败 scratch 因自动审批策略拒绝未能清理，精确手工候选见[接收记录](../iterations/2026-10-18-devtools-catalog-ba45-intake.md)；完整接受仍 **0/154**。

2026-10-18 新修订接收：Studio 已冻结并独立核验提供方 `9c17b7b91e84f1c7` 目录和九份无签名候选。54 项 capability 与 6 项 View 操作对应实际包声明；九包映射 33/154 个源 ID，121 个仍无包操作映射。先前 Spring 孤项及 27 项 capability 目录元数据缺口在新候选的静态声明层解决。View 操作不是 Pi 动态工具；签名包、完整源工具范围和九包全量真实运行尚未验收。完整接受仍 **0/154**，JSON Object 依用户决定保持禁用。见[九包接收记录](../iterations/2026-10-18-devtools-catalog-9c17-nine-packages-intake.md)及[154 项逐项缺口](devtools-catalog-revision-gaps-devtools-catalog-2026-10-18-9c17b7b91e84f1c7.md)。以下较早修订的数字保留为历史记录。

同日续验：冻结 URL 文本资源 0.1.1 候选已通过当前源码测试程序的隔离真实 Host 与现有 Debug EXE Worker 的资源确认、转交和编码执行；旧 0.1.0 因缺当前必需 profile 被 Host 拒绝。此为一项合成输入的程序化流程，未验原生界面、Pi（该包未声明 Pi 工具）、正式签名或其他平台；完整接受仍 **0/154**。证据见上述[接收记录](../iterations/2026-10-18-devtools-catalog-9c17-nine-packages-intake.md)。

九包隔离注册表安装准入 9/9 通过，默认全禁用、权限全未授权；用户配置没有安装。Agent Assist 与 Spring 的六项 View 操作尚缺包内单项目录及 Studio 对应 profile，不能按能力工具计数或注册给 Pi；[接口需求](view-operation-directory-request-2026-10-18.md)已反馈提供方。完整接受仍 **0/154**。

Studio 已实现[View 操作目录 Host 预览](view-operation-directory-v1.md)的清单校验与轻量列表投影，合成正反例及隔离注册表通过；统一搜索、收藏/最近、定位回执和提供方新版包仍待。现有九包不会因该预览自动获得单项入口或可调用能力，完整接受仍 **0/154**。见[阶段记录](../iterations/2026-10-18-view-operation-host-profile.md)。

2026-10-18 最新接收：提供方 `d084f541be736aed` 不可变修订和 Diagnostics 0.1.4 已按原字节冻结；Studio 核对 11 文件的 154 ID 目录、六包实际文件和收据。Diagnostics 的输出契约和 11 项目录元数据静态预检通过，剩余 27 项能力缺目录元数据；Spring 映射、正式签名包和原生界面验收仍缺。[154 项逐项缺口](devtools-catalog-revision-gaps-devtools-catalog-2026-10-18-d084f541be736aed.md)与[接收记录](../iterations/2026-10-18-devtools-catalog-d084-diagnostics-014-intake.md)记录范围。完整接受 **0/154**，JSON Object 依用户决定保持禁用。

同日续验：Diagnostics 0.1.4 已在当前 Windows Debug 的隔离 Host/Worker/Pi 中按目录加载并完成 11/11 项合成报告、权限/启停/卸载十阶段；正式签名安装、原生 UI、结果接力、完整源工具范围和跨平台仍待，完整接受仍 **0/154**。证据与限制见上述接收记录。

2026-10-18 接收方对已声明候选目录的操作增加双向覆盖与重复声明校验；冻结 `3c7c...`、中间 `41ae...` 通过，后续 `d7d...` 因 Text 收据映射不一致仍拒绝。该校验只证明目录声明一致，不提高完整接受数，详见[阶段记录](../iterations/2026-10-18-devtools-catalog-bidirectional-validation.md)。

六包实际清单与冻结映射的[独立只读审计](../iterations/2026-10-18-devtools-six-candidate-audit.md)确认 53/53 操作可对应实际能力，同时量化 38 项缺目录分类元数据、四份冻结收据仍为目录索引编码未核验、Text 七项缺逐操作收据引用；提供方后续四份修订收据已单独核验匹配，但需下一不可变修订正式绑定。完整接受仍 0/154。

当前冻结修订的[154 项逐项缺口清单](devtools-catalog-revision-gaps-2026-10-18.md)已按提供方未覆盖范围生成；32 项候选标签中只有 31 项具有本修订六包的操作映射，`spring-actuator` 是未映射孤项。清单不提高完整工具接受数，见[阶段记录](../iterations/2026-10-18-devtools-revision-gap-ledger.md)。

2026-10-18 Studio 已只读冻结提供方独立目录修订 `devtools-catalog-2026-10-18-3c7c5aa8ad679a14`，11/11 文件、目录索引及语义映射通过接收校验。154 项源目录中六个无签名候选包映射到 31 个不同源 ID；这只是候选关联，正式签名、完整 scope 与运行验收仍缺，完整接受仍 0/154。JSON 对象候选的修订收据已匹配，但按用户决定保持禁用。见[本次接收记录](../iterations/2026-10-18-devtools-catalog-revision-intake.md)。以下同日较早的活动目录观察保留为历史证据，不代表本次冻结修订。

2026-10-18 最新只读接收对账：提供方未提交活动目录仍为 154 ID，但相对冻结 dev.105 的版本/状态 76、scope 70、discovery 76 项变化；其中 discovery 比上一观察新增 58 项关键词/别名变化。正式签名包仍为 0，须由提供方交付新的不可变目录版本与包收据，不能原地更新冻结矩阵。JSON 对象 candidate-07 逐文件 37/37 匹配，但包内字节与 candidate-06 完全相同，包外目录索引编码仍不可机器核验；用户暂不启用决定不变，完整接受仍 0/154。见[目录需求](devtools-catalog-release-request-2026-10-18.md)与[JSON 收据需求](devtools-json-object-candidate07-receipt-request-2026-10-18.md)。

2026-10-18 后续只读对账：活动目录与迁移表摘要再次变化，但 154 ID 和版本/状态 76、scope 70、discovery 18 项相对冻结快照的差异数量未变；候选包/能力映射继续变化，`acceptedCapabilities=0`、正式签名包 0。保留旧观察并以[更新的交付需求](devtools-catalog-release-request-2026-10-18.md)追踪最新摘要；冻结矩阵与完整接受 0/154 不变。

2026-10-18 晚些时候只读对账发现提供方活动目录仍为 154 ID，但同名 `dev.105` 相对冻结快照已有 76 项版本/状态、70 项 scope、18 项 discovery 变化；当前两份源文件未提交，正式签名插件包计数 0。Studio 保留冻结矩阵，已形成[下一版目录与包交付需求](devtools-catalog-release-request-2026-10-18.md)，完整接受仍 0/154。

2026-10-18 Studio 签名插件列表改用发现/重载时缓存的发布者与可回退版本元数据，避免管理界面刷新在全局注册表锁内读取所有签名包磁盘目录。安装/升级/回退/撤销专项和目标包完整性拒绝通过；首次版本缓存时序失败已修正并保留记录。百真实签名包慢盘及本轮源码跨平台运行待验，154 项完整接受仍 0。见[阶段记录](../iterations/2026-10-18-signed-listing-cache.md)。

2026-10-18 Studio 结果来源证明、捕获和确认保存改为目标插件内存快照；接收工具搜索改为内存全目录投影，避免单项结果接力读取无关签名包磁盘元数据。Rust 静态与 5 项结果专项通过，其中 Studio 派生 WASI 包经真实 Worker 的结构化对象接力通过。用户暂不启用的 JSON 对象候选保持禁用，正式提供方全集与跨平台未验，154 项完整接受仍 0。见[阶段记录](../iterations/2026-10-18-result-targeted-projection.md)。

2026-10-18 手动工具准备与桌面能力调用的目标插件来源/运行时判断已改用内存清单，不再为一个调用构造全插件列表并读取无关签名包元数据。Rust 静态检查与 Inspect 8/8 真实 Host/Worker 回归通过；合成 View 的手动准备 HTTP、真实 Worker 取消与回收专项随后也通过。百签名包慢盘时延、原生窗口和其他平台待验。154 项完整接受仍为 0。见[阶段记录](../iterations/2026-10-18-targeted-runtime-lookup.md)。

2026-10-18 Studio 对 Inspect 0.1.1 无签名候选复验：独立 Host/真实 Worker 8/8，嵌入 Pi/Broker 的 8 项结果和 10 个授权/安装阶段通过；成功 scratch 已清理。当前测试 Host 源码与保留 Worker EXE 的组合得到验证，原生窗口未在本轮运行。用户选择暂不启用的 JSON 对象插件保持禁用，154 项完整接受仍为 0。见[复验记录](../iterations/2026-10-18-inspect-current-chain-recheck.md)。

2026-10-18 提供方目录对比默认核验矩阵指向的冻结 dev.105 快照及其 SHA-256，并比较范围与发现元数据；已知 Django/Java Trace 历史版本差异单列，不误报为新漂移。定向 4/4 通过。用户选择暂不启用隔离 JSON 对象插件，真实执行与结果接力待验收，完整接受仍 0/154。见[阶段记录](../iterations/2026-10-18-provider-catalog-drift-guard.md)。

2026-10-17 Studio 自有合成 `tool.open.v1` 夹具通过真实 Host 安装/轻量列表/禁用 403/启用 View 源读取/再次禁用 403 的隔离 HTTP 生命周期；后续增加目标切换和插件版本的 View 回执复核，五文件 74/74 通过。这验证 Studio 接收端边界，不代表 ZiDevTools 已交付支持该 profile 的包或完成原生定位，154 项完整接受仍 0/154。见[阶段记录](../iterations/2026-10-17-tool-open-profile.md)。

2026-10-18 ZiDevTools 交付 Inspect 0.1.2 无签名 `tool.open.v1` 候选目录。Studio 核验 616/616 文件及清单预检；原收据的目录索引编码为文字描述，后来提供方新增结构化修订收据，Studio 独立核验目录索引 `matched`。隔离 Windows Host 专项对真实候选安装副本、默认禁用、8 项列表摘要、主 View 读取及重新禁用后的 403 通过；候选 View JS 与 Studio SDK 的浏览器层定位专项对 8 项 ID 均返回 `opened`，未知 ID 返回 `not_found`，未触发执行；Studio React 目录点击到主 View 消息发送也有独立集成专项通过。原生窗口中的完整可见流程、签名和跨平台仍待验收。用户选择禁用的 JSON 对象插件及其权限未改。154 项完整接受保持 0/154；详见[接收记录](../iterations/2026-10-18-inspect-012-tool-open-intake.md)与[收据接口修订需求](inspect-012-receipt-interface-request.md)。

2026-10-17 Studio 为大量 View 应用增加 `application.directory.v1` 预览接收能力：提供方可在 activity 声明分类、别名和用途，Host 有界校验，工具中心无新增侧栏图标地筛选/搜索。既有 Spring candidate-02 未声明此 profile，继续归“其他应用”，也没有可调用 capability；需下一独立版本与收据，154 项完整接受仍为 0/154。见[合同](application-directory-v1.md)及[阶段记录](../iterations/2026-10-17-application-directory-profile.md)。

2026-10-17 Spring Actuator 候选核验后，Studio 将 HTTP View 桥等待预算从 30 秒调为 75 秒，使其覆盖 60 秒确认弹窗与 8 秒网络请求；超时仍向 Host 请求取消。27 项定向测试通过，原生长等待尚未验；154 项完整接受仍为 0/154。见[阶段记录](../iterations/2026-10-17-http-view-confirmation-budget.md)。

2026-10-17 Studio 冻结 Spring Actuator 0.1.1 candidate-02 无签名评审目录，42/42 文件与包外收据一致；真实 Host 定向测试验证禁用/授权、View 源加载、确认前不联网、确认后固定 health GET 与 503 JSON 诊断结果。原生 View 操作、正式签名、完整独立工具范围与其他平台未验，154 项完整接受仍 0/154。见[阶段记录](../iterations/2026-10-17-spring-actuator-candidate02-intake.md)。

2026-10-17 Studio 的 `service.http.get.v1` 成功响应审计故障复核已在真实 Host 中通过：终态审计追加失败时返回稳定错误、不新增跨工具结果引用；正常请求/拒绝/取消同次通过。这只关闭 Spring Actuator Host 的一项失败边界，轮转恢复、其他网络 conformance、提供方正式包和完整 scope 仍待，完整接受仍 0/154。见[阶段记录](../iterations/2026-10-17-http-audit-fault-conformance.md)。

2026-10-17 Studio 冻结并逐文件核对无签名 JSON Object candidate-06（37 文件、328,768 字节），真实 Host/Worker 已完成对象源工具→明确确认→对象接收工具→再次捕获→保存，嵌入 Pi 已完成搜索、按需加载、调用和撤权拒绝。此包是 `result.json.v1` 协议样本；未完成原生 UI、正式签名、其他平台或 154 项逐项接受，完整接受仍 0/154。见[阶段记录](../iterations/2026-10-17-json-provider-candidate06.md)。

2026-10-17 最新只读核对：提供方活动 `docs/tools.json` 仍为 154 ID、无增删，但相对 Studio 既有矩阵已有 69 项版本/状态漂移；当前文件未提交，不能直接覆盖矩阵。Inspect 0.1.1、冻结 Text/Trace 三包共 15 个能力均未声明 `tool.directory.v1` 分类，`plugin-candidates` 下仍无正式 `.zicode-plugin`。Studio 已向授权的 DevTools 原会话发送精确目录元数据与稳定包/收据需求；见[阶段记录](../iterations/2026-10-17-provider-directory-readiness.md)。完整接受仍 0/154。

2026-10-17 Studio 资源接收目录在 Host 分页和 facet 计数前排除输出工具自身，41 项合成同 MIME 目录仍给出完整 40 项首页；Rust 2 项、前端 50 项专项通过。该目录修正不代表正式 DevTools 实包或全部 154 项已接入，见[阶段记录](../iterations/2026-10-17-resource-receiver-prepage-exclusion.md)。

2026-10-17 Studio 的输出接力目录已具备 MIME、来源/分类、收藏/最近和分页；现在补上新查询或关闭时的在途搜索取消，网关与接力专项 48 项通过。当前版本真实弹窗及正式 DevTools 包仍待验收，154 项完整接受数不变；见[阶段记录](../iterations/2026-10-17-resource-receiver-search-cancel.md)。

2026-10-17 Studio 工具目录和命令面板现在会取消过期目录搜索请求，真实 Windows Debug 中已有 Inspect 0.1.1 的目录 24→3→2 项筛选及截图通过；这改善了百项目录交互，不等于 154 项全量提供方包已接入，见[阶段记录](../iterations/2026-10-17-tool-search-cancellation.md)。

2026-10-17 Studio 签名包预览现列出每项工具的 ID/标题，折叠列表可搜索；154 项合成清单前端测试、Windows Debug 五项签名测试包只读预览与截图已核对。未安装提供方新包，完整接受仍 0/154；见[阶段记录](../iterations/2026-10-17-signed-plugin-tool-list.md)。

2026-10-17 Studio 签名包选择改为只读预览，显示工具数、权限、密钥指纹与信任状态，需再次明确点击才安装；Windows 隔离 Debug 真实窗口已核对预览卡，未安装测试包。签名清单摘要的载荷绑定有专项回归。此项只改 Studio 通用安装体验，正式 DevTools 全量接受仍 0/154；见[阶段记录](../iterations/2026-10-17-signed-plugin-review.md)。

2026-10-17 Studio 签名插件的验签后解包与暂存清单校验已移到注册表锁外；提交阶段仍重读发布者信任、执行版本与回滚检查。无信任确认时暂存目录清理有定向断言，签名相关 7 项通过、2 项外部候选专项 ignored；严格 Clippy、本地 Debug 构建及隔离启动烟测通过。尚无正式 DevTools 签名包可做原生全链验收，154 项完整接受仍为 0；见[阶段记录](../iterations/2026-10-17-signed-extraction-lock-scope.md)。

2026-10-17 Studio 开发插件安装现先在注册表锁外核对源目录摘要、复制到唯一暂存目录并复核清单与内容，再在锁内切换插件和刷新状态；旧包备份在释放锁后删除。失败准备会清理本次暂存，Windows 重解析点在复制遍历时显式拒绝。相关开发插件测试 11/11、真实 Host 预览→安装专项 1/1、Rust 静态检查通过；新 Debug EXE 已构建并完成隔离启动存活检查。并发延迟、原生安装操作与其他平台仍待验，完整 154 项接受仍 0。见[阶段记录](../iterations/2026-10-17-developer-install-lock-scope.md)。

2026-10-17 Studio 开发插件只读预览的完整目录摘要扫描现于注册表锁外执行；Host 只短暂读取受管根路径，其他插件操作不必等待候选目录读取。安装阶段的源目录/暂存摘要复核保持原约束。静态门槛通过，定向测试与空间收尾见[阶段记录](../iterations/2026-10-17-developer-preview-lock-scope.md)；此改动不提高 154 项完整接受数。

2026-10-17 Studio 本地开发插件改为“选择目录并只读预览 → 用户明确安装”的两阶段流程。预览显示身份、版本、发布者、能力数量及声明权限；安装前和复制到暂存后均核对目录内容 SHA-256，源目录发生变化就要求重新预览。Inspect 0.1.1 的真实 Windows Debug 管理页已显示 8 项能力预览卡，本轮没有点击安装；Rust/前端定向各 1/1、静态检查和本地 Debug 构建通过。此流程不改变无签名候选的正式验收状态，154 项完整接受仍为 0；见[阶段记录](../iterations/2026-10-17-developer-plugin-preview.md)。

2026-10-17 Studio 开发插件安装路径补齐复制后完整清单一致性与失败暂存清理，避免同 ID/版本但权限或能力变动的目录进入安装，也避免无效暂存积累。定向 1/1 与 Rust 静态检查通过；这不替代正式签名包完整性或提供方全量工具验收，见[阶段记录](../iterations/2026-10-17-developer-plugin-staging-integrity.md)。

2026-10-17 Studio Host 接收端现在一次合并报告通用 `requiredProfiles` 缺项。冻结 URL 文本资源 candidate-02 的原样清单同时报缺 `output.schema.v1`、`tool.directory.v1`，仍拒绝安装；注册表专项 61/61 与 Rust 静态检查通过。提供方仍需新候选/收据，真实 Worker/原生界面及全部工具接受没有因此完成；见[阶段记录](../iterations/2026-10-17-plugin-profile-aggregate-error.md)。

2026-10-17 目录漂移接收门槛：Studio 新增只读差异脚本，显式传入提供方版本化 `tools.json` 才比较 154 项 ID、版本、状态；可再指定冻结快照核对 scope 文本与发现元数据。当前未冻结的 DevTools 工作树 ID 仍为 154，相对历史矩阵有 66 项版本/状态变化，相对冻结 dev.105 有 62 项 scope 文本、12 项发现元数据变化；冻结 dev.105 与历史矩阵本身还有两项版本差异。现不自动覆盖矩阵或抬高完整接受计数，等待正式快照及包外摘要核对；见[阶段记录](../iterations/2026-10-17-provider-catalog-drift.md)。

2026-10-17 矩阵来源校验：修正 `catalogSnapshotPath` 指向实际已记录摘要的 `dev.105`；新增自动检查冻结目录和迁移清单摘要、154 项精确覆盖、逐项 scope/状态/阻塞说明、状态及完整接受计数。Trace 两项后续版本观察保留显式例外，不视为冻结快照的逐行版本，也不改变 0/154 的完整接受数。见[阶段记录](../iterations/2026-10-17-devtools-matrix-provenance.md)。

2026-10-17 Studio 将仓库内冻结的旧 Inspect 7 项实际 WASI/Pi/Worker 专项接入 Developer platform 必需矩阵；本机 Windows 7 项与十阶段权限生命周期通过，CI 收据与隔离 scratch 清理经核对。当前公开四平台成功运行使用旧源码，尚未验证该新门槛在 macOS/Linux；它不等于 Inspect 0.1.1 的 8 项或全部 154 项正式接受。详见[阶段记录](../iterations/2026-10-17-devtools-inspect-ci-gate.md)。

2026-10-17 Studio 通用工具中心已把 4 项及以上的已打开工具折成单个选择器，目录搜索/分类/收藏/最近及按需表单维持原路径；这解决了 Inspect 8 项复验观察到的横向标签拥挤。31 项定向测试、类型/设计检查、React 与 CSS 打包通过；Windows 1442×931 真窗口截图确认四项下拉、当前工具关闭确认、改进后的按钮对比度及无横向滚动，Home/Enter 切换已复验。窄窗口及跨平台待验。此改动不新增提供方能力，不改变 154 项完整接受数（0）；见[阶段记录](../iterations/2026-10-17-opened-tool-picker.md)。

2026-10-17 当前 0.4.2 Windows Debug 对已启用的 Inspect 0.1.1 隔离安装重新完成 8/8 原生目录发现、按需表单、执行和结果展示，并观察无效 YAML 返回 `INVALID_INPUT` 后相邻工具仍能成功执行。已安装 606 文件/目录索引与包外收据复核通过，截图归档；旧 Debug 的 8/8 和同包接力证据不重复计数。横向工具标签在同时打开 8 项时需要滚动。该候选仍无签名，其他 OS、模型自主调用和完整源工具范围未验，154 项完整接受仍 0；见[当前 Debug 复验](../iterations/2026-10-17-inspect-011-current-debug-native.md)。

2026-10-17 当前 0.4.2 Windows Debug 原生窗口使用两份分别交付的无签名
DevTools Text 与 Trace 候选，完成 Base64 解码 → Java 异常链的**反向跨包**
预览、显式确认、执行和结果展示。两份已安装目录分别核对外部收据
13/13、346/346 文件；没有保存或发送给模型。此证据补足真实独立插件
结果互通方向，但正式签名生命周期、完整工具范围和其他系统仍待验，
完整接受保持 0/154。见[原生阶段记录](../iterations/2026-10-17-text-to-trace-native-transfer.md)。

2026-10-17 接收 Text 0.3.0 candidate-03：15 文件收据核对通过，Windows
当前 Debug Worker 与真实 HTTP Host/Worker 已运行新增 JSON 校验、通用 SQL
格式化基本样例，并经 Host 目录搜索、按需加载和动态调用；包含无令牌、
业务错误和停用拒绝。后续真实嵌入 Pi 已发现 7 项候选工具、按需加载并
执行两项新增能力，撤权后旧工具被拒绝；仍未验证模型自主选工具。
同一候选的 SQL 文本结果已在真实 Host/Worker 中经过预览、未确认拒绝、
确认后转交 Base64 编码并返回新结果引用；这只验证同包跨能力的协议链路。
提供方当前 JSON 1.2.0、
SQL 格式化 in-progress 0.3.1 与 dev.105 冻结矩阵不同；SQL 候选尚不覆盖
独立程序的方言和格式选项。原生 UI、签名及其他 OS 未验，完整工具
接受仍 0/154。详见[阶段记录](../iterations/2026-10-17-text-candidate03-intake.md)。

2026-10-17 Studio 加固未来目录类工具共用的单层项目目录入口：每级使用
不跟随链接的句柄打开，Windows 再核对打开后重解析点；目录专项 4/4
通过，含检查后同名条目被链接替换。尚无目录树/文件字节授权或提供方正式
签名包，完整接受仍 0/154。见[阶段记录](../iterations/2026-10-17-directory-handle-nofollow.md)。

2026-10-17 Studio 修复输出 `oneOf` 被输入声明白名单误拒的问题，并补齐输出
声明中重复 `required`/联合 `type`、空 `enum` 与注解类型的安装门槛；
通用 Capability 16 MiB 预检和插件 Worker 256 KiB 请求的边界已分别说明。
输出协议回归 3/3，随后保留 Windows Debug EXE 的真实 Worker 用例 1/1 通过；
这不是签名提供方包验收，
完整接受仍 0/154。详见[阶段记录](../iterations/2026-10-17-plugin-output-schema-isolation.md)。

2026-10-17 Studio 通用工具表单可对 Host 支持的 array/object 字段使用
有界 JSON 编辑器，保留结构化输入类型，并拒绝重复键、精度损失和未实现的
schema 关键字。前端工作台 130/130、类型/静态检查与组件浏览器截图通过；
尚无签名提供方包的原生完整流程，完整接受仍 0/154。范围与截图边界见
[迭代记录](../iterations/2026-10-17-structured-tool-input.md)。

2026-10-17 Studio 收紧通用插件 `inputSchema` 安装门槛：逐层拒绝 Host
尚未实现的关键字与类型、错误的长度/数量/数值界限、重复 required 项及非对象子声明，
避免百余工具接入时把未生效约束误当成有效约束。协议子集见
[互操作规范](devtools-interoperability.md)，实现与回归见
[本轮记录](../iterations/2026-10-17-plugin-input-schema-gate.md)。
这是 Studio 侧协议可靠性改进；未安装或验收提供方新包，完整接受仍 0/154。

2026-10-17 新 Diagnostics 0.1.3 审核目录只读接收：503 文件、4,287,534 字节与包外收据逐项路径/长度/SHA-256 一致，但目录未签名、包摘要为 null。其清单要求 `output.schema.v1` 却无任何 `outputSchema`/`maxResultBytes`，Studio Host 安装门禁会拒绝；快速提示现可报此项。188 项预算/功能与亮暗 View 为提供方收据证据，Studio 未运行新包；接口需求与边界见[接收记录](../iterations/2026-10-17-diagnostics-013-intake.md)。完整接受仍 0/154。

2026-10-17 Studio 目录读取候选补充 Windows 重解析点门槛：逐级目录和单层枚举均显式拒绝 `FILE_ATTRIBUTE_REPARSE_POINT`；实际 Windows 符号链接回归、目录模块 3/3 和相关 Host HTTP 1/1 通过。它保护供文件、去重、目录对比等工具共用的单层元数据入口，但仍不提供递归文件字节流或正式 `resource.v1`，不改变 154 项完整接受数；见[阶段记录](../iterations/2026-10-17-directory-reparse-guard.md)。

2026-10-17 后续接收门槛：Studio 对 `E:\zi-devtools\release\plugin-candidates` 只读复核仍未见 `.zicode-plugin`。已向授权的 DevTools 原会话明确要求优先交付一个可重复构建的正式签名容器和独立收据，允许先覆盖范围清楚的文本/SQL 子能力，但必须如实标记部分 scope；manifest 要声明实际使用的 `tool.directory.v1`、`output.schema.v1`，收据要固定包 SHA-256、签名发布者、文件清单和向量结果。Studio 不读取对方源码作为运行依赖，不把未签名目录或接收端临时测试包记为正式交付。待收到绝对包/收据路径后逐字节核对并完成真实 Host/Worker/Pi/界面验收；完整接受仍 0/154。

2026-10-17 接收 `url-text-resource-0.1.0-candidate-02` 的未签名目录收据：Studio 对原目录及冻结副本各核对 92 个文件、603,424 字节，SHA-256 全部一致。真实 Host/Worker 门槛在注册表安装阶段失败，因为能力带 `directory` 元数据但缺 `tool.directory.v1` 必需声明；其 `outputSchema`/`maxResultBytes` 还需要 `output.schema.v1`。需求已发给 DevTools 原会话，请其生成新候选，不能改冻存候选。没有 Worker 执行或原生展示，完整接受仍 0/154；见[接收记录](../iterations/2026-10-17-url-text-resource-intake.md)。

2026-10-16 提供方新生成 `spring-actuator-0.1.1-candidate-02`，更新收据报告22个 Draft 2020-12 schema 与21项 schema vectors 通过，并覆盖 cursor/event/confirmation/resource vectors；View guard 用例通过。Studio独立核对审核目录42个文件、130,016字节的路径/长度/SHA-256及文件集合，全部匹配且没有 `.pyc`。但收据仍为 `packageSha256=null`、未签名 review directory、非 `.zicode-plugin`，源码 dirty，manifest仅HTTP GET、scope不完整；未安装/运行，完整接受仍0/154。

2026-10-16 之后复核提供方 0.1.1 候选收据：审核目录 `E:\zi-devtools\release\plugin-candidates\spring-actuator-0.1.1-candidate-01` 有42个文件、172,765逻辑字节；我按收据逐项核验路径/长度/SHA-256，42项完全匹配。收据 `packageSha256=null`，明确是未签名、不可安装的 review directory；manifest仍只声明HTTP GET，完整scope未交付。收据还包含37,273字节 Python `__pycache__`，已要求提供方从候选清单剔除并重生成收据。Studio未导入/运行，完整接受仍0/154。

2026-10-16 后续只读复核：提供方已在 `confirm.request.schema.json` 中加入 Host 生成的 `confirmationId`，并增加确认过期、步骤/目标/权限代次不匹配及重放拒绝向量。最新快照为41个文件、171,668逻辑字节，仍无 `.zicode-plugin`/receipt，manifest仍仅声明 HTTP GET，catalog仍明确完整 scope 未交付。Studio未运行或导入活动候选；完整接受仍0/154。

2026-10-16 11:20 CST 重新读取 `E:\zi-devtools\plugins\spring-actuator` 活动候选：40个文件、154,945逻辑字节，目录未跟踪且无 `.zicode-plugin`；manifest仅声明 `service.http.get.v1@=1.0.0-preview.1`，catalog仍为 `scopeComplete=false`、`fullSourceToolDelivered=false`。任务提案 README 已映射 Studio 五个 Host 路由，但 confirm schema 缺少 Studio 草案要求的 Host 生成一次性 `confirmationId`；已发回原 DevTools 会话，尚待复核。未接收/导入候选，完整接受仍0/154。

2026-10-16 为 Java/Django 环境诊断形成 [`service.environment.inspect.v1` 接口需求](devtools-environment-interface-request.md)，覆盖受控选择可信程序、固定检查、结果脱敏、确认和取消。它仍是需求草案，未实现 Host profile、未获提供方确认，也不改变完整工具接受数。

Spring Actuator 的受控 HTTP GET Host 实现状态见 [`service.http.get.v1` 预览记录](service-http-get-preview.md)：固定路由、View 确认、loopback HTTP/TLS 成功与拒绝路径、结构化审计及在途取消已有定向Host证据；操作系统默认根证书、公网DNS与完整跨平台conformance、真实提供方包和Pi/View验收仍待完成。该Host能力进展不等于工具已接入；全目录接受数仍为0/154。

2026-10-16 对当前 `E:\zi-devtools` 未提交目录做只读比较：154项无增删，但37项工具版本与范围变化、5项由planned转为in-progress，目录版本头仍为 `0.82.0-dev.105`。这是活动工作树而非冻结交付，Studio保留旧矩阵基线；差异和文件摘要见[目录漂移审计](devtools-catalog-drift-2026-10-14.md#2026-10-16-目录在途变化非冻结输入)。

同次核对发现提供方 `spring-actuator` 1.1.1 scope 新增后台任务中心与 JSON 报告导出，而当前 Host HTTP GET profile 不含任务生命周期和文件结果交付。Studio已形成[后台任务与报告接口需求](devtools-actuator-task-interface-request.md)，等待提供方正式 schema/fixtures；HTTP-only 子集不计为全工具接受。

2026-10-16 提供方活动工作树出现未提交的 Spring Actuator HTTP View 和 `plugin.task.lifecycle.v1` 草案；目录自身仍标明 HTTP-only、未覆盖完整 source scope。Studio只读审查已反馈结果引用泄露、身份封装、事件恢复、重复 JSON 键及缺失的结果资源提案文件；未收包、未发布任务 profile，0/154不变。详见[接口需求与草案评审](devtools-actuator-task-interface-request.md#提供方草案审查结果2026-10-16活动工作树)。

后续两次只读复核观察到上述多项已在活动草案中修订，最新快照为32文件、61,416逻辑字节，但仍未提交、未打包、无稳定收据。报告 provenance/时间/指纹 Host 绑定、报告字段一致性、任务回放序号/终态可机器验证及 origin 解析向量仍未解决；具体反馈见[任务与报告接口需求](devtools-actuator-task-interface-request.md)。不得将其HTTP子集或草案计入完整接入，DevTools仍0/154。

紧接着的活动候选更新增至33文件、64,999逻辑字节；严格重新解析发现新编辑的 `report.schema.json` 有 JSON 语法错误，`report-facts.schema.json` 的条件约束层级也不正确。旧快照 JSON 解析通过不能用于当前文件。仍无插件包或稳定收据，0/154不变；档案记录见[迭代审查](../iterations/2026-10-16-devtools-actuator-task-interface.md#current-schema-follow-up-2026-10-16)。

严格重复键扫描复查当前候选（33文件、64,989字节）后确认26个 JSON 中有2个错误：报告 schema 语法无效，facts schema 重复定义 `items` 键。上述更正已反馈提供方；没有接收包，接入状态仍0/154。

提供方后续修复了 facts schema 重复键及 item 条件层级；当前33文件、65,113字节，严格解析仅剩 `report.schema.json` 的语法错误。报告边界负向 vectors 仍缺，插件包和收据仍未交付，0/154。

其后任务回放 schema 增加了 required cursor/snapshot 字段；最新观察33文件、65,329字节，严格解析仍仅 `report.schema.json` 一处错误。报告反例向量和插件包仍待提供方完成。

后续候选增至35文件、73,797字节，新添报告与 cursor 负向向量，但无可执行 schema/vector 验证器，报告 README 的文件引用也未同步；`report.schema.json` 仍解析失败。无 `.zicode-plugin`/receipt，0/154。

后续更新修正报告 schema 语法并新增 `verify-contract.py`；28个 JSON 严格解析、脚本自带报告/cursor向量均通过。但该脚本未调用其 schema validator 函数，不能证明向量经过 JSON Schema 校验；Studio已反馈修正要求。候选36文件、89,451字节，无包/收据，完整接受仍0/154。

提供方随后接通了自定义 schema evaluator，并修复其误用 facts fragment 的首轮断言；当前观察38文件、129,809字节，29个 JSON 解析及其 10 resource、9 custom schema、10 cursor vectors 均通过。该结果限于自定义 validator 覆盖范围，未形成正式包或 Studio 运行验收，0/154。
2026-10-15 接收模型辅助 View candidate-03 的冻结副本和外置摘要，6件文件完整性及 Studio 组件挂载通过；这是 `agent-runner` 的有限单轮文字模型预览，不含 MCP、RAG、文件、跨工具接力或后台任务。原生签名安装、权限与实际模型调用待验收，154项完整接受数仍为0；见[阻塞原因](devtools-blocked-tools.md)。

2026-10-15 后续图片可移植化进展：ZiDevTools 独立仓库新增 `zi-image-core` 和单能力 `zi-image-wasi`，后者只实现 `devtools.image.resize`。诊断收据显示直连三项分别需5.638B、2.125B、22.532B fuel，16MP线性内存峰值200,540,160 bytes；旧版Studio Worker以10M fuel执行三项均失败，属历史结果。Studio现已实现[能力级图片缩放预览profile](resource-image-resize-preview.md)：30B fuel、10秒、单个256MiB guest memory、全局2/插件1、512MiB/次准入预留（聚合1GiB），并通过静态检查和4项定向测试。准入预留不是OS进程硬内存限制；目标平台峰值内存、实际插件包/目录/权限/界面流程仍待验收。ZiDevTools 尚未交付 `.zicode-plugin`；完整DevTools工具验收仍0/154。

2026-10-14 增补[Worker 并发隔离](worker-isolation-budget.md)：单插件活动调用上限 8、全局 64；范围及验证边界见文档。完整工具接受数不变。

2026-10-14 只读发现提供方未提交目录中 `agent-runner` 与 `super-clipboard` 范围、版本变化，但目录版本号仍为 dev.105；冻结基线暂不覆盖，接口与交付要求见[在途目录变化](devtools-catalog-drift-2026-10-14.md)。

2026-10-13 补充：[Trace 候选接收与当前运行记录](devtools-trace-acceptance.md)接收并核对 Java/Django 两项未签名候选；Windows Pi→Host→Worker 发现、按需加载、两条基本样例及10阶段权限生命周期通过。真实原生 View、全部边界、签名生命周期和其他 OS 待验收，完整接受仍为0。

更新：2026-10-09。持续目标尚未完成。

2026-10-11 当前证据：[Pi 权限生命周期回放](devtools-current-pi-lifecycle.md)以当前源码 Host/保留 Worker/Pi1.1.0完成 Inspect 7、Transforms 23 个基本操作与两组10阶段权限检查；150次未授权等调用、90次缓存权威性调用拒绝，50个Worker均回收。对应13条目的当前证据与人读原因已同步，旧超时仍保留为历史记录。不是完整来源工具接受，154项完整接受仍0。

2026-10-11 补充：[关闭工具应用内确认](tool-directory-navigation.md#关闭工具的应用内确认2026-10-11)已完成默认取消、键盘循环和焦点恢复，实际Windows取消保留/明确关闭隔离/重开空白通过；103项回归通过，不增加完整工具接受计数。

2026-10-11 补充：[当前诊断候选运行验证](diagnostics-current-runtime.md)完成实际Windows通用工作台11基本样例与1历史边界样例、生产Worker142向量语义比较；46 raw报文仍未覆盖。旧失败保留，完整工具接受仍0。

2026-10-11 补充：[手动调用排查记录](manual-call-diagnostics.md)提供固定错误提示和有界元数据；实际Windows超时、显式终态查询、独立DevTools基本操作及主动恢复通过。不会以错误响应自动解锁，154项完整工具验收仍为0。

2026-10-11 补充：[多工具单行切换与窄屏布局](tool-directory-navigation.md)已通过实际 Windows WebView/Host 验证。
八个真实诊断工具打开不执行，切换保留输入与结果；资源输入控件横向溢出修复。首轮真实 HTTP 500 与第二轮脚本文案误判保留，最终专项通过；不增加完整工具验收计数。

2026-10-11 补充：[保存响应不确定后的只读核对](resource-save-recovery.md)已接入 Studio 资源保存对话框。真实 Host/Worker 验证保存响应被拦截后核对成功、同长度文件修改后拒绝确认，均不额外写入；59 项前端回归通过。当前对话框内核对不能代替持久交易日志、原生完整界面、真实 DevTools 算法或其他 OS 验收，154 项完整接受仍为 0。

后续[项目保存记录候选](save-attempt-recovery.md)补充关闭工具/刷新页面后的只读恢复入口，使用现有输出目录临时收据而非第二套内容副本。64前端回归、41资源域Rust及真实HTTP/Worker最终专项通过；子进程无Drop退出、两次新Host且无来源运行会话的恢复分别有验证。尚非完整应用崩溃/断电、持久交易终态、原生完整界面或其他OS验收，154完整接受仍0。

## 目标与范围

通过独立插件体系接入 Zi DevTools 的全部工具，覆盖已实现、进行中和规划条目。保持独立版可运行、两个项目独立构建和数据隔离；Studio只消费版本化插件包和公开契约，不引用提供方源码、配置、数据库或启动其独立EXE。

当前目录基线以机器可读清单记录的提供方0.82.0-dev.105快照为准，共154项：91项标记implemented、20项in-progress、43项planned。这些是提供方声明，未在本会话逐个验证。新增、重命名、拆分和工具版本变动必须更新接入清单；不能把今天的154项当永久固定范围。

- [逐项接入矩阵](devtools-all-tools-matrix.md)：154条目、版本、源状态、接入状态及原因。
- [暂不能完整接入清单](devtools-blocked-tools.md)：逐项责任方、所缺接口和重开条件。
- [机器可读清单](devtools-all-tools-matrix.json)：完整原始scope、评审路径、来源摘要和首批能力证据。
- [图片工具接口需求](devtools-image-interface-requirements.md)：dev.91新增流程及图片/截图资源、接力、确认保存与提供方交付要求；尚非已发布Host协议。
- [诊断候选接收与接口需求](devtools-diagnostics-acceptance.md)：11项自包含报告分析包已按53文件摘要接收，真实Worker五秒兼容失败及后续观察边界逐项记录。

## 当前进度与口径

完整工具验收为0项。JSON、Base64、SHA-256三个条目中，固定dev57包的五项能力已有Windows真实Host/Worker/Pi/View证据；包内工具版本1.1.0不同于当前独立版1.1.3，不能推定当前版本及完整scope已接入。

2026-10-09此前Windows开发EXE通用工具工作台的Base64编码worker_timeout（5220ms）保留；优化dev运行时编译热点后，当前EXE真实搜索、加载、主动编码/解码、展示结果分别494/626ms成功，切换保留输入及结果。仅两个基本样例，不是完整工具接受；旧失败见previousManualToolAcceptance，当前证据见currentManualToolAcceptance及技术博客iterations/wasi-startup-2026-10-09。[运行成本与边界](wasi-runtime-performance.md)说明测量范围。

后续已将5个JSON排版漂移文件精确恢复到原冻结SHA，索引和WASM未改，13文件完整验证及既有真实HTTP专项重新通过，旧失败保留。当前EXE另完成Inspect84/Transforms164个可表达Worker语义用例（0失败，20个不能原样传输的raw用例单列未覆盖）及真实工作台JSON→YAML/URL解码两个基本样例1252/1015ms。见JSON currentRuntimeVerification及技术博客iterations/fixture-integrity-2026-10-09。该阶段Pi失败未重验，不能用Worker/UI通过替代；后续当前Pi证据见[2026-10-11生命周期回放](devtools-current-pi-lifecycle.md)，全工具接受仍0。

当前主状态与机器清单一致：3项试点子集有历史验证、27项候选包已接收待完整验收、13项待提供方插件包、43项待Host扩展、4项待Host管理接口映射、1项待Host符合性验收、20项提供方部分实现、43项规划未实现，合计154项。每项只计入一个主状态；其额外接口需求仍记录在行内。纯计算评审路径不是可行性证明，实包/预算/授权/跨平台仍要验证。

目录条目不等于能力数量。每个工具需继续拆分其操作、输入类型、输出、平台和写入行为；部分完成必须展示已验证子能力和未覆盖范围，不能用一个操作通过代表整个工具完成。合成1000条摘要只是规模测试，不计作实际工具接入。

## 推进顺序

1. **纯计算**：提供方抽离有界算法并交付独立WASI包，新增操作固定schema和工具版本，覆盖文本/数据及诊断报告解析。先核对预算，不盲目扩大首批8192字节协议。已有Java/Django文本报告解析不因名称涉及系统就一律等进程接口。
2. **资源与结果**：Studio实现通用资源grant、文件身份/内容版本、流式读取、进度/取消、结果类型与显式发送到。保存、覆盖、删除分别预览并由用户同意，处理版本冲突和恢复；再接入文件、图片、数据库、备忘和日程。
3. **服务与受控进程**：发布网络、凭据引用、模型、MCP、受控程序及任务协议；逐目标授权、超时/取消、幂等和脱敏审计。Java/Python等允许用户指定可信程序，不允许任意shell或启动DevTools独立程序替代插件。
4. **桌面能力**：逐OS实现截图、录屏、音频、剪贴板、快捷键及窗口回调；明确支持平台、采集授权、资源预算和真实设备验收。Windows专有功能可以声明仅Windows支持，不冒称全平台，也不自动从总目标中删除。
5. **平台能力与例外**：插件安装器、MCP导出、任务管理等逐操作映射Studio通用Host，验证实际入口及行为。DevTools自身EXE/MSI更新不能原样移植，应记录独立版专属理由、可拆校验算法与Studio插件生命周期替代路径。

每一阶段同步提供方接口需求、版本化契约和conformance材料；首批冻结契约不私自扩展。进行中的工具允许先交付已实现子能力，规划条目保留待办和原因，不能静默遗漏。

## 完成与例外要求

2026-10-09 Host资源候选推进到[输入draft.4](resource-input-contract.md)：可信父窗选择/明确确认、隔离View引用交付和读取已通过实际浏览器/Host链路。该证据使用派生授权fixture，完整原生壳、DevTools资源实包、WASI图片执行及输出/接力保存仍待完成；不改变154项完整验收计数，也不把Host输入候选视作完整resource.v1。

后续Windows原生开发程序的输入确认/读取/撤销已单独验证，发现并修复临时到正式会话的凭据绑定与顶部授权说明遮挡。该项仍使用Studio验收fixture；操作系统文件对话框、DevTools资源实包、图片执行/输出接力保存、其他OS与新冻结EXE未验收。dev.95全154条目版本/scope/原因/责任方已核对，完整工具验收仍0。

每项完整接入必须有：完整scope的操作映射、版本化包/工具/schema、权限声明与输入输出用例、真实发现→加载→执行→展示、必要的结果传递及用户确认写入、超时/取消/错误/日志、撤权/更新/失败隔离、支持OS与对应证据。

Windows原生Tauri壳的五子能力及结果互通已验证；模型自主发现/调用、原生View取消、更新链路及其他OS仍待验收。同次Pi取消与WASI进程回收证据见Worker取消文档，不能替代完整工具验收。组件/mock通过不替代实包和真实环境；重用Host内置能力只有实际插件入口和等价行为验证后才算接入。

无法原样接入或当前阻塞的每项必须记录：工具ID/版本及操作范围、具体理由、缺失接口或提供方能力、责任方、替代方案、重新接入条件和最近证据。暂时阻塞与架构/OS固有限制分开，不能以“等待Host”“不支持”一句话结束。

整体交付必须做到全目录无遗漏：已接入条目有真实证据，未接入条目有上述逐项说明。存在待办时持续标记未完成；不能用首批五能力、目录分页或一份方案文档宣告所有工具接入完成。

## 独立交付与磁盘规则

本轮仅做目录审计与目标文档，读取提供方公开目录是维护操作，Studio运行时不依赖该本机路径。后续以提供方交付的版本化目录快照更新矩阵，不引入公司代码或运行环境。

沿用单一构建缓存，文档变更不启动Rust构建或下载；有用缓存保留。Windows交付保留完整目录与EXE，不生成应用ZIP。开发记录持续同步技术博客项目档案。






## 下一批交付请求（2026-10-09）

已向提供方原会话发送[九项纯文本计算工具交付需求](devtools-next-compute-request.md)，按dev.105具体scope逐操作验收；这是批次排序，不缩小154项总目标。候选03Windows基本View与Pi机制证据已记录到矩阵，完整scope/正式profile/模型自主调用/签名更新及其他OS仍待。

后续接口需求见[下一批插件接口需求](devtools-next-batch-interface-requirements.md)：补充JWT/CIDR/color/unicode/YAML完整范围、regex/diff多字段输入与结果映射，以及时间/随机/网络能力边界。它是待评审需求，不更改冻结首批协议或宣称扩展已经可用。

2026-10-09本轮真实Pi回归补充：Inspect候选yaml.from_json及文本转换候选url.decode出现worker_timeout；两者当前Pi门禁未通过。历史23操作/权限流程通过证据保留，不外推为当前回归通过。预算保持5000ms，原因待分段定位，详见devtools-inspect-runtime-acceptance.md及逐工具矩阵。

## 2026-10-09 通用工具结果与最近记录

本轮progress，详见技术博客档案`iterations/tool-result-2026-10-09/work-log.md`。工作台直接展示已知版本规范文本；业务失败明确提示、不写最近，重试清旧结果，原始响应可折叠。13项定向测试/check通过；真实Windows Base64成功→失败→重试→展开响应已检查1442×931浅色截图，只读持久记录确认失败不变、成功revision+1。全量typecheck仍有Habits/Watch两个既有mock类型错误，console/其他平台未验。复用EXE及依赖，只构建当前tool-center前端产物；154项矩阵/fullToolsAccepted0保持，Pi/取消/工具级收藏与最近筛选/结果接力授权等继续推进；未发布/改版本/生成ZIP。

## 2026-10-09 工具级收藏与最近目录

本轮progress，新增全部/收藏/最近工具入口，Host按当前工作区和场景筛选、搜索、排序后40项分页；个性化页绑定目录与访问记录修订，已卸载工具/应用入口不混入工具列表，浏览仍只读取元数据。Windows真实收藏→列表/搜索、最近→按需表单→URL解码→返回自动置顶通过；再次从收藏执行Base64后标签保持移除收藏，刷新可恢复。截图发现并修复旧翻译缓存覆盖动态标签问题，失败日志保留。

静态Rust/check通过，Rust筛选5项通过（4目录相关+1已有图像测试），前端25项定向通过；全量typecheck仍仅Habits/Watch两个既有错误。新EXE SHA 1c0172828795ec5b9376cbe82ae1544ec38b901874a6d8036b23243026595b59，0.1.0/单target/已有运行资源，未发布/ZIP。进程10/10最终退出。全部154范围与fullToolsAccepted0保持，其他OS/console/全仓回归未验，分类/命令面板/取消/结果接力授权/Pi等继续推进。证据见技术博客iterations/tool-access-directory-2026-10-09/work-log.md及互操作文档新增章节。

### 2026-10-09 通用工具结果接力

通用工作台新增Host捕获结果→兼容接收端搜索→字段映射预览→确认执行，以及保存预览/取消/确认。Windows原生URL解码→独立文本插件Base64编码→保存交付物通过，取消后已有12文件摘要不变，确认后新增2文件（1产物）；45项前端定向通过，截图与持久证据见技术博客iterations/tool-result-flow-2026-10-09。矩阵manualResultFlowVerification记录本轮边界；所有154项状态/完整接受0不变，不能把这条数据链推广为所有工具验收。接收端最近记录、复杂资源/其他运行时和多平台仍待。

### 2026-10-09 工具来源分组

当前通用工作台可在完整目录中按声明来源筛选，并组合收藏/最近/搜索，保持40项分页和按需加载。实机273目录/18来源、文本转换23项、空收藏来源恢复、来源+收藏+搜索→Base64执行及205项来源第二页/切换归零通过；31前端/6Rust筛选通过。矩阵manualSourceDirectoryVerification记录证据边界；全量154状态和fullToolsAccepted0不变。跨插件任务分类/别名仍待双方协商的元数据扩展，接口草案单列，不改冻结提供方包。

### 2026-10-09 当前 Pi 机制重验终态

此前超时记录保留；当前EXE303fd49a、当前源码Host及嵌入Pi0.84.2重验Inspect7/Transforms23基本操作和各10权限阶段全部通过。150次旧缓存拒绝、11次独立插件对照、Inspect业务错误恢复通过，50Worker全部回收/管道关闭，预算仍5000ms。13个相关条目piVerified和currentPiReplay更新，既有失败证据保留；完整154范围及fullToolsAccepted0保持。无模型请求，完整源scope、原始字节、签名生命周期和其他OS仍待。详见[当前运行验收补充](devtools-inspect-runtime-acceptance.md)和技术博客iterations/current-pi-replay-2026-10-09。

### 2026-10-09 具体工具命令入口

命令面板可直接检索具体工具，复用宿主40项分页、收藏/最近和当前工作区作用域；选中只打开表单，实际执行仍需显式点击。同一工具重新定位保留输入/结果，8页上限保持，左侧固定入口不增加。Windows实际搜索/收藏→Base64打开执行、最近重新打开保留、273项第二页通过；56项定向/check通过，全量typecheck两项既有错误保留，console/其他OS未验。矩阵toolCommandEntryVerification单独记录，154完整接受仍0。

### 2026-10-09 通用类型输入

Studio工作台补齐平面整数/数值/布尔及同类型枚举，保留0/false/空字符串与可选省略，显式执行前拒绝精度丢失、非法数值和范围错误。Windows真实自有Worker夹具发现→加载→执行→展示保持原类型，错误输入未产生调用；76项定向回归/check通过。矩阵typedInputVerification单列宿主证据，不代表DevTools对应scope已完成；154状态/fullToolsAccepted0保持。嵌套/数组/资源/其他schema关键字、类型化结果映射和其他OS仍待，详见技术博客iterations/typed-tool-inputs-2026-10-09。

### 2026-10-10 接力接收端最近使用

通用工具结果经显式确认执行成功后，当前工作区/场景记录接收工具recent，失败/缓存重放不重复记；历史保存失败保留成功结果并提示，不能诱导重算。Windows实际URL解码→Base64编码→命令面板最近首位通过，持久revision19→20（源执行）→21（接收执行）、收藏保持；94项定向/check通过。失败/重放/多跳/迟到/无resultRef分支为组件验证，未外推原生全量。矩阵receiverRecentVerification记录，154/full0保持。普通工具取消需求见[独立Host扩展草案](manual-tool-cancellation-request.md)，后续Host候选进展见下节。

### 2026-10-10 普通调用取消Host候选

实现[manual.tool.call.v1](manual-tool-call-v1.md)：Host先登记绑定完整作用域/目录修订/输入摘要，再单次执行；取消确认与执行终态分开，活动16/总128/结束保留60秒，避免无界记录。真实HTTP接当前源码Host和既有生产Worker验证提前取消不启动Worker、运行中取消、禁用后取消、外工作区拒绝、重复取消/执行及新句柄恢复。3个Worker均回收/管道闭合；取消12ms，目录+其他插件探测122ms（单次样本，不是性能分位数）。4项新验证及3项既有生命周期回归通过。

这不是原生取消按钮验收：前端/生产EXE未接入，WASI和其他OS未验，夹具不是DevTools算法。154个工具的完整接受仍0，矩阵manualCallCancellationVerification只记录宿主能力，技术博客证据iterations/manual-tool-cancel-host-2026-10-10。


## 2026-10-10 可信界面取消接入补充

manual.tool.call.v1现已接入工具中心：Host能力探测、prepare UUID、执行、取消ACK与实际终态分开、不确定状态查询、旧Host回退。切换应用保留工具中心及执行，busy禁止关闭/重复执行；取消不写最近，迟到成功保留真实结果。当前Windows debug EXE/真实WebView/Studio夹具验证取消后新调用恢复、输入结果保留及recent21→22；95项定向测试通过。详见manual-tool-call-v1.md及技术博客iterations/manual-tool-cancel-ui-2026-10-10/work-log.md。历史Host-only条目保留其当时验证范围。

本轮不修改DevTools；154项逐工具接受仍0。WASI/其他OS、运行中原生关闭、状态过期后的安全恢复入口、独立分发目录和全部源工具scope仍待验；夹具不支持result capture，不能代替结果接力/保存验收。


## 2026-10-10 普通调用状态恢复源码候选

新增[manual.tool.reconcile.v1](manual-call-reconciliation-v1.md)，prepare保存原Host实例身份，call-status明确unavailable后才允许可信前端请求恢复。prepared在同一锁下封闭，active仅请求取消且不作为终态，已退休句柄在同Host不能再启动；跨Host或离线保持锁定，不自动重放、不推断业务成功/失败，也不写成功recent。无需DevTools改造。

103项前端/8项Rust（含真实HTTP+保留生产Worker）通过，3/3 Worker回收及管道关闭。初次真实HTTP启动观察超时、最终审计worker_timeout保留；同配置重验通过，不提高预算。TTL推进仅测试中进行。新生产EXE/原生截图、WASI及其他OS未验；154逐工具接受仍0。证据技术博客iterations/manual-call-recovery-2026-10-10/work-log.md。此前取消界面实机证据不能代替本扩展原生验收。


## 2026-10-10 状态恢复Windows原生补验

后续已用当前debug EXE b98554661f9ee4c5347e588433be08fb630dab5e4093113421107aeca910a34a/0.1.0实际验证：目录发现/按需加载Studio夹具→真实Worker成功但测试网络侧丢弃响应→锁定且recent不变→生产60秒TTL自然过期→原Host身份恢复证明→解锁并提示核对，无自动重放→主动新UUID调用成功展示→recent22→23且收藏不变。原生浅色1442×931截图已检查。源/运行目录五项资源摘要匹配，无ZIP/新全运行副本；正常关闭后10采样自有进程剩余0，临时夹具2文件1029B已清除。

这是故障注入与Studio合成guest验收，不代替真实写入事故、跨Host旧进程结束、WASI/其他OS、全部DevTools工具算法或独立分发目录；原首次启动超时仍待诊断。154完整接受仍0。详见manual-call-reconciliation-v1.md和技术博客iterations/manual-call-recovery-native-2026-10-10/work-log.md。


## 2026-10-10 诊断实包接入通用工作台

修复通用平面表单拒绝 $id/default 注解的问题：$id 只作为字符串标识，不请求外部URI；default 不注入缺失参数，未支持的引用/约束继续拒绝。Inspect7/Transforms23/Diagnostics11静态schema探测由30/41提升为41/41，其中Diagnostics0/11→11/11；这不是所有源工具的覆盖率。

实际Windows debug EXE b98554661f9ee4c5347e588433be08fb630dab5e4093113421107aeca910a34a /0.1.0复用原隔离个人profile，冻结源包与已安装包各456文件核验通过；真实目录搜索→打开加载→WASI执行→报告展示11基本样例通过，13次Host调用12成功/1 INVALID_REPORT，均HTTP200。未填写secondary时真实请求仅有text；Spring等显式secondary保留，Spring输出脱敏。业务错误保留输入，无成功结果；修正后重试、笔记切换后返回保留结果通过。随后真实诊断SQL报告→Base64编码，预览无commit，显式确认后执行且结果精确匹配；未保存数据/调用模型。

62项定向测试、check、React构建通过；全项目typecheck仍两项既有Habits/Watch测试类型错误，未修改其他工作。原生页面console/pageerror均0，正常关闭后采样10个自有进程剩余0；没有单独采样生产Worker管道闭合，不能外推。首次驱动误用必填字段精确label导致0执行等待失败，保留native-driver-attempt01.json；改成匹配实际含星号标签后最终通过，不是产品超时。

截图已实际检查：浅色原生1442×931、WebView1440×900/DPR1.25（PNG1800×1125），左侧固定工具入口，无每能力新增icon；表单/结果/接力分区可读。仍有可用性问题：可选secondary排在必填text前且标签无语义；长表单结果在首屏下方，多工具标签会换行。提供方应在下个独立版本为text/secondary提供通用title/description（区分左右配置/补充报告），Studio另改通用字段优先级和结果定位，不能在Host硬编码11项业务。

本轮仅修复源码解析并复用EXE更新现有public前端，不编译Rust、不复制完整运行目录、不改0.1.0、不发布/ZIP，无清缓存。前扫描先结束再开始测试/构建，前后exit0/UnknownEntries0；逻辑增量target +112 B、独立.cache +0 B、task-scratch +14467 B、site +0 B，树不可相加，不主张释放卷空间。既有profile及插件保留供复验，本轮未新增临时安装。

154项状态及fullToolsAccepted=0保持，11项仅增加逐能力genericWorkbenchObservation。正式诊断profile、2MiB源scope与8192字节候选差异、历史Worker141通过/1超时/46raw跳过、签名升级回滚、WASI取消、其他OS、完整源功能均待验，详细逐工具原因继续见原矩阵。goal active。

证据见技术博客项目档案 iterations/diagnostics-tool-center-2026-10-10，逐工具矩阵 providerCandidate.genericWorkbenchObservation。

## 2026-10-10 跨插件分类与别名目录扩展

本轮progress：实现通用 tool.directory.v1 / 1.0.0-preview.1，schema2显式声明后支持12种任务分类、别名与描述；旧包归入未分类，固定工具入口不增加左侧icon。Host执行UTF-8预算/控制字符/重复别名校验；NFKC搜索、来源+分类+收藏/最近组合、40项分页及按需表单加载。桌面筛选并排，窄窗口纵向；修复切换设置返回后翻译缓存恢复旧计数的问题。大文件只增加注册调用、profile分支及18项翻译，主要逻辑拆为独立模块。

70前端定向、27注册表Rust、1真实HTTP通过；Rust check/clippy通过，fmt既有漂移保留，check exit0（既有133 warnings/7 infos）。全量typecheck仍HabitsApp.test.tsx:53和WatchApp.test.tsx:63两项旧错误，未改其他工作。Windows实际当前0.1.0 debug EXE验证原273+Studio合成1000项目录，跨来源文本500、来源组合250、第二页、全角别名、收藏/最近均通过。浏览detail/invoke均0；选择后只加载1表单并显式执行1次，结果精确展示。深浅主题计数500、600×900窄窗口无横溢出、console/pageerror0；截图实际检查。Browser plugin not available，使用已捆绑Playwright连接真实Windows WebView；原生窗口截图另存。未验证手机平台。

实际反馈后修正三项驱动问题：含选项label精确匹配、JSON输出误按原始字符串断言、隐藏应用grid计数；失败记录保留，不能当产品超时。首次截图真实发现计数1273/过滤500不一致，修复并新增翻译刷新回归，再跑70项和原生深浅验证。

本轮未改DevTools或冻结包，不推断其业务类别；提供方需按独立契约在下个插件版本声明分类/别名/描述，并提供收据及符合性证据。当前旧包仍未分类。154项原状态/fullToolsAccepted=0保持；千项为规模夹具，不是新增1000个工具，也不是全源scope验收。其他OS、提供方metadata实包、正式发布、完整工具功能继续待验。

本地版本0.1.0不变，复用单target/Cargo缓存，build:local无installer/ZIP/全运行副本；完整target/debug目录和EXE保留。EXE SHA 89d2504f3bcff4513589949a4f3c0c062df8c8428634be60e00a7363910f25d8；最终5项public源码/运行资源摘要一致，详见delivery.json。正常关闭采样10自有进程，剩余0。两个本轮合成插件4文件355796B及2注册项删除被自动审批以blocked by policy拒绝（未返回更具体原因），未绕过，原profile和测试插件暂留，不能声称已清理或释放空间。

前后只读空间扫描exit0，UnknownEntries0；逻辑树不相加，保留有用缓存，卷空间不作为本轮释放量：
- E:\zicode-studio-desktop\target：逻辑差异 2220540430 B。
- E:\zicode-studio-desktop\.cache：逻辑差异 0 B。
- E:\zicode-studio-desktop\.cache\task-scratch：逻辑差异 828030 B。
- E:\zicode-studio-desktop\site：逻辑差异 0 B。

证据：[阶段工作日志](C:/Users/ax2/Documents/技术博客/zicode-studio-desktop/iterations/tool-directory-metadata-2026-10-10/work-log.md)、verification-summary.json、native-result.json、theme-result.json、delivery.json；协议见 docs/plugins/tool-directory-v1.md，独立便携快照在阶段contract-snapshot。goal active。

## 2026-10-10 通用工具表单与结果定位

本轮progress：通用字段按必填优先、同组保持提供方顺序；title/description以文本展示，说明和必填提示通过aria-describedby关联，不改输入key/默认值/可选省略语义。新增“查看最近执行结果”与“返回输入”：用户点击才滚动/焦点定位，不自动抢焦点、不触发调用或保存。成功和业务错误均支持，结果区增加分隔。跳转顶部留白修复窄屏悬浮按钮覆盖入口。实现位于独立通用字段/输入/结果模块，公共i18n大文件只增5项映射。

最终72项定向前端测试（13文件）、check与React/CSS构建通过；既有133 warnings/7 infos和project-terminal-engine 20px样式警告保留。全量typecheck仍HabitsApp.test.tsx:53及WatchApp.test.tsx:63两项旧错误；未修改其他工作。首次新增测试漏大括号导致测试解析/check/typecheck失败，修复后通过，初始log保留；移除新增3处非空断言警告，回到既有133项。

Windows实际当前debug EXE/0.1.0，冻结诊断0.1.2源包与安装包各456文件摘要复验通过，目录发现→按需打开Django SQL→必填text在secondary前且真实英文说明展示→显式执行成功→结果/输入往返→INVALID_REPORT→返回输入修正重试→笔记切换保留结果通过。最终单轮3次调用（2成功/1业务错误），实际请求均仅text，跳转不新增调用；console/pageerror0，不保存产物/不请求模型。单元覆盖描述HTML转义、全部平面控件的说明关联、false/0/空字符串/可选省略及无自动焦点。未执行真实数据库连接。

Browser plugin not available；使用已捆绑Playwright连接实际Windows WebView。身份标题/工作区路径、非空、无错误覆盖层、执行结果、焦点、截图已验。浅色桌面1440×900/DPR1.25（PNG1800×1125）、600×900窄视口截图已实际检查；目标不再被悬浮按钮遮住，无横向溢出。首次原生驱动在600宽点击隐藏的笔记侧栏超时30秒，已保留native-attempt01-hidden-notes.json/png，恢复桌面视口后通过；不是工具执行超时。第二轮图片暴露输入跳转入口覆盖，保留inputs-narrow-before-scroll-margin.png并加留白后最终复验通过。

本轮只改Studio前端，不改DevTools/冻结包/Rust/权限/执行协议，无新临时插件、依赖树、target或完整运行目录副本；完整target/debug和EXE保留，版本0.1.0不变，无installer/ZIP。EXE SHA 89d2504f3bcff4513589949a4f3c0c062df8c8428634be60e00a7363910f25d8，最终4项public源码/运行资源摘要一致。正常关闭两次运行，最终采样10自有进程剩余0；未单独采样生产Worker管道，不能外推管道关闭。上一轮两个测试插件删除审批拒绝仍保留，本轮未再次删除或绕过；无释放空间主张。

前扫描结束后才测试/构建；前后扫描exit0/UnknownEntries0，逻辑树不可相加，缓存保留：
- E:\zicode-studio-desktop\target：逻辑差异 2026 B。
- E:\zicode-studio-desktop\.cache：逻辑差异 0 B。
- E:\zicode-studio-desktop\.cache\task-scratch：逻辑差异 -1288826 B。
- E:\zicode-studio-desktop\site：逻辑差异 0 B。

待验收：深色主题/其他OS/屏幕阅读器/所有源工具scope/签名升级回滚；本轮不能覆盖上述范围。提供方后续独立版本仍需为text/secondary提供业务title及中文description；目前英文技术说明可读但语义不足，Host不得猜测业务。154项状态和fullToolsAccepted=0保持，goal active。完整说明见 docs/plugins/tool-form-presentation.md；[阶段日志](C:/Users/ax2/Documents/技术博客/zicode-studio-desktop/iterations/tool-form-navigation-2026-10-10/work-log.md)、native-result.json、verification-summary.json、delivery.json记录证据和边界。

## 2026-10-10 资源Worker主动授权失效

本轮progress：检查已有资源输入draft4/Worker模块快照draft2/原生View调用后，补齐活动资源计算的主动授权监视。独立lifecycle模块每100ms轮询完整身份/权限/包和模块证明、资源确认/版本/有效期；失效或证明panic设置本次既有取消标志。最多两个监视器，随作用域正常/异常退出并join；无新队列/长期线程。资源配额持有至Worker回收、管道和监视器退出，保留结果前复核；进程清理失败优先返回worker_cleanup_failed，不能被权限错误覆盖。两项并发、五秒执行和全部字节预算不扩大。无新HTTP/SDK权限，仍为内部资源候选，不发布resource.v1。

最终资源域12项Rust通过/1项环境专项ignored；该环境专项随后显式运行1项通过，未把ignored算通过。实际HTTP当前源码Host+Studio自有WAT+现有兼容EXE首次五场景通过，加入模块变更后六场景通过；最终build:local更新EXE后同配置六场景再通过。六项为权限撤销、插件停用、凭据轮换、模块内容变化、资源撤销、实例停止；全部无需主动cancel调用，观察自动取消信号后同PID cancel_live/reaped/pipes_closed，配额释放且无旧result。五种可恢复情形重新授权/恢复后新材料新UUID执行成功。原有未确认拒绝、严格schema/桌面鉴权、两项满载429、HTTP断开不释放实际配额、busy期间bootstrap及锁可用、显式取消恢复、128条内存审计回归通过。

最终六次检测样本(ms)：permission=89, disabled=83, credential=94, module=100, resource=104, runtime=90。这是启动观察点暂挂的控制实验，不是性能分位数或100ms SLA，也不是WASI算法指令级中断证明。模块场景改的是自有临时夹具字节并恢复，不代表签名包更新/回滚已验。运行实例仍为Host测试内存登记；没有原生操作系统界面/真实Pi实例或DevTools图片算法验收。证明检查可能产生模块摘要IO和锁等待，低端CPU/IO/内存压力仍待。进程清理失败优先分支为代码保护，未注入真实kill/wait失败。

Rust all-target check/strict clippy通过，fmt既有漂移保留；仅格式化两个自有新模块，未格式化冻结包。初次环境专项误加不存在的exact-filter-ignored参数，测试未执行，actual-host.log保留；改正参数后通过，无预算放宽。证明/执行panic单元测试打印的synthetic失败为预期注入，不是未处理的产品错误。普通资源域测试日志resource-tests-final.log，实际终态actual-host-delivery.log/json，源码门槛rust-static-final.log。

只修改Studio、保留原716项dirty；不改DevTools或冻结提供方包。0.1.0不变，复用单target及D:/Work/.caches/cargo，build:local --debug --no-bundle，无installer/ZIP/全运行目录副本；完整target/debug和EXE保留，SHA 1e2fc4e87138dd6b7a52f80ce7b8e7a91d5e0afce5a379f4f16ff8890510d416。最终4项public源码与运行目录摘要一致，Rust源码摘要列于delivery.json。成功Host专项按原有路径校验清除自身临时目录；历史失败host-resource-worker-d56bb201-62dc-4ed4-8473-d2bff10430bb保留。之前两个目录测试插件删除被审批拒绝仍保留，本轮没有重试该删除或绕过。无释放卷空间主张。

前扫描终态后才测试/构建，后扫描亦exit0，UnknownEntries0；逻辑树不可相加，保留有用缓存：
- E:\zicode-studio-desktop\target：逻辑差异 129552620 B。
- E:\zicode-studio-desktop\.cache：逻辑差异 0 B。
- E:\zicode-studio-desktop\.cache\task-scratch：逻辑差异 0 B。
- E:\zicode-studio-desktop\site：逻辑差异 0 B。

154项逐工具状态和fullToolsAccepted=0不变。资源Host生命周期取得进展，但图片/文件实包、二进制输出登记/预览、跨工具资源接力、显式保存、持久审计、原生运行中撤权/停止、正式升级/回滚和其他OS仍待；不能将六项夹具实验推广为全部工具接受。协议说明docs/plugins/resource-worker-lifecycle.md；[阶段工作日志](C:/Users/ax2/Documents/技术博客/zicode-studio-desktop/iterations/resource-worker-lifecycle-2026-10-10/work-log.md)、verification-summary.json、actual-host-result-delivery.json及delivery.json是本轮证据。goal active。

## 2026-10-10 有界模块证明读取

结果证明/资源捕获改为打开句柄后的固定缓冲区读取（最多2MiB+1），拒绝空/超限/短读/观察到的长度变化；借用快照同样校验。24项分域测试通过，ignored仍单列；资源真实HTTP专项七项失效在新debug EXE 50b0766d11ebb41a39fac7bef93d3c7055b80e2fe7b6b4b438cff15198ffdafb /0.1.0上复验通过，含模块超限自动取消/回收/管道结束及恢复。静态check/strict clippy/local build通过，复用缓存/运行目录，无ZIP。保持全部154项状态/full0；同长度写入/打开前替换、全局证明作用域、原生/其他OS/真实图片工具和二进制结果流仍待。详见[阶段日志](C:/Users/ax2/Documents/技术博客/zicode-studio-desktop/iterations/bounded-module-proof-2026-10-10/work-log.md)及docs/plugins/bounded-module-snapshots.md。goal active。

本轮清理补记：多输入 HTTP 成功夹具 `E:\zicode-studio-desktop\.cache\task-scratch\multi-input-http-2290b40a-d9e8-4562-8adb-446e9c477971` 保留 24 文件/329604 B；自动审批以“blocked by policy”拒绝精确目录删除，无更具体原因、未执行删除、未换方式重试。收据和摘要见 bounded-module-proof-2026-10-10 阶段，未声称释放空间。


## 2026-10-10 插件执行修订隔离

普通Worker完成校验和结果证明改为插件包/场景授权世代，无关插件权限、其他场景和无变化扫描不使本次结果失效；目标撤权/重授及字节相同的托管重装仍拦截旧调用。目录继续使用全局修订。56项相关测试通过（29 registry/3 detached/12 result/12 resource），ignored 3+1单列；两个显式环境专项用当前源码Host和当前0.1.0 EXE 4b3f1dba65db7ddb28b0624a90a9d1860dc4b4c092efb395208a76016ea1792d复验通过。资源专项新增无关修改后实际成功结果/回收/管道结束，原七项失效仍取消；DevTools冻结Base64包执行、确认保存和幂等通过。check/strict clippy/build:local通过，fmt既有漂移保留。完整154项状态/full0不变，原生Pi/GUI运行中生命周期、正式签名升级链路、其他OS和完整源scope仍待。详见[阶段日志](C:/Users/ax2/Documents/技术博客/zicode-studio-desktop/iterations/scoped-plugin-revisions-2026-10-10/work-log.md)和docs/plugins/scoped-execution-revisions.md。goal active。


## 2026-10-10 成功缓存授权绑定

成功调用缓存绑定插件包/场景授权世代、能力与模块摘要；目标撤权后重授/重装拒绝旧缓存，保留记录且不自动重算。无关插件/场景继续重放。新错误idempotency_authority_changed经HTTP409和客户端固定复核提示交付，不透传服务端message。初次Pi restored暴露客户端把新码隐藏为http_500，修复前失败证据保留。

23项Rust及23项客户端测试通过；3个显式环境专项在当前源码Host+新0.1.0 EXE a762416337d14b73739dc5d0b32a641451b882344990d3b33c000a9bad2f1d82通过：真实缓存仅1Worker且3次旧缓存拒绝不重启，跨插件接力确认/幂等，Pi动态目录/加载/7样例/10授权阶段/21旧授权缓存拒绝/35旧目录拒绝/6独立对照。18Pi Worker全部回收/管道结束，阶段启动数匹配。Text13/Inspect493冻结文件收据核验通过。check/strict clippy/build:local通过，fmt既有漂移保留；typecheck仍两项Habits/Watch既有错误，未修改其他工作。

154范围/full0保持，非原生GUI或模型自主调用/全源scope/其他OS/跨重启永久幂等接受。详见[阶段日志](C:/Users/ax2/Documents/技术博客/zicode-studio-desktop/iterations/cache-authority-2026-10-10/work-log.md)及docs/plugins/cached-call-authority.md。goal active。

清理：本轮三个Pi目录1562文件/7476337 B已存证，删除被自动审批以blocked by policy拒绝，无更具体原因，0文件移除、不换方式；准确路径见阶段cleanup-candidates.json。此前已拒绝目录未触及。


## 2026-10-10 资源Worker原始二进制输出基础

内部resource.wasi.output.draft1支持guest创建/64KiB分块追加/精确长度封存，最多四项合计32MiB、4096次调用；显式选择仅限input draft2模块快照。原始帧携带严格版本/类型/长度/SHA-256描述符，不使用Base64；未封存、trap、非零退出和非法JSON丢弃所有输出。独立模块承载实现，大型plugin_worker.rs仅必要接线，保留其他工作。

20项Worker测试通过、4 ignored单列；其中两项真实环境专项显式运行通过。新0.1.0 EXE a09b982e19efd7caf4c0d055d2e32996941f3452bbfde9107c4f5e5f2c566d45完成2MiB原始输出及恢复、四类拒绝/失败、启动取消/过期deadline，8个Worker全部回收/管道结束。旧资源Host真实HTTP授权/配额/取消/断连/七项失效/无关修改成功路径回归通过。Host由源码测试进程启动，不是独立GUI；WAT为Studio传输夹具，不是DevTools图片算法。初次guest测试夹具错误和clippy失败均保留；修正后check/strict clippy/build:local通过，fmt既有漂移保留。

完整154项状态/fullToolsAccepted=0不变。生产Host尚未启用输出profile或登记/预览/接力/确认保存，实际图片算法、完整源scope、原生GUI及其他OS仍待；不能把承载基础通过视作全工具接入完成。协议[resource-worker-output-candidate.md](E:/zicode-studio-desktop/docs/plugins/resource-worker-output-candidate.md)，证据[阶段日志](C:/Users/ax2/Documents/技术博客/zicode-studio-desktop/iterations/binary-worker-output-2026-10-10/work-log.md)和verification-summary.json。goal active。


## 2026-10-10 Host派生输出资源登记

资源Host新增manifest显式resource.wasi.output.draft1选择、原始帧验证及结果schema校验，整组原子登记到现有资源库。原owner、来源证明和父资源授权链保持；原输入撤销/过期清理后代。输出与输入共享32条/128MiB预留，单次最多4项/32MiB；两个Worker/五秒保持，不授予文件写入或跨工具权限。旧JSON通道保持。

16项资源域测试通过、1 ignored单列；增强真实HTTP专项用源码Host和新0.1.0 EXE 37fecec8ee9b8a4120f427908a54d9e2953201fc3f5bb7f4ae42c37b596f9bb6通过：2MiB输入→二进制输出→资源登记→同owner再次执行→完整分块读回，越权拒绝、祖先级联撤销，已封存后trap及声明outputSchema错误都未登记资源。4个新输出Worker全部回收/管道结束；原旧资源HTTP授权/两槽配额/取消/断连/七项自动失效/无关修改成功/运行时停止回归同次通过。初版3Worker通过记录保留；追加schema校验后重新check/strict clippy/build与实测。fmt既有漂移保留。

全部154项状态/fullToolsAccepted=0不变；可信预览/媒体检查、跨工具用户授权、确认保存、持久审计/幂等、实际DevTools图片文件算法、原生GUI/Pi交互和其他OS仍待。不要把同owner链式执行称跨工具接力，也不要把内部confirmed可读标记称用户批准保存。旧JSON资源结果schema尚待统一。文档[Host输出候选](E:/zicode-studio-desktop/docs/plugins/resource-host-output-candidate.md)，证据[阶段日志](C:/Users/ax2/Documents/技术博客/zicode-studio-desktop/iterations/host-binary-output-2026-10-10/work-log.md)及verification-summary.json。goal active。


## 2026-10-10 二进制输出发布前复核

输出摘要/描述符准备移到资源库锁外，准备完成后复核当前授权、源资源、共享配额和取消，再整组插入；不增加排队/缓存/profile。19项资源域测试通过，1 ignored另行显式运行。新0.1.0 EXE 563c368be723f23ad3292f1d0d4b5be271a627ce53c1534c04f83650de03ce4a的增强真实HTTP专项通过：Worker已结束/完整2MiB输出准备好但尚未登记时，取消、源撤销、权限撤销、禁用、凭据变化及准备后占满配额六项均零输出登记；无关插件变更保持成功。七项均确认库锁可获取、原Worker已回收/管道结束和最终槽位释放。连同旧2MiB读回/链式执行/schema失败样例，本轮11个二进制输出Worker闭合；旧JSON生命周期专项同次回归通过。check/strict clippy/build:local通过，fmt既有漂移保留。

154项工具状态/fullToolsAccepted=0保持；以上是源码Host测试构建的确定性发布前观察点与真实生产Worker，非原生GUI/Pi/DevTools算法或全部指令窗口/OS接受。可信预览、跨owner用户确认传递、保存、幂等/持久审计、实际提供方资源包仍待。文档[输出发布边界](E:/zicode-studio-desktop/docs/plugins/resource-output-publication.md)，证据[阶段日志](C:/Users/ax2/Documents/技术博客/zicode-studio-desktop/iterations/output-publication-2026-10-10/work-log.md)及verification-summary.json。goal active。

## 2026-10-10 插件资源输出预览

可信父级新增按点击读取的PNG/JPEG/WebP、纯文本和二进制预览；引用白名单、完整SHA-256、字节/像素预算、关闭/切换清理及每5秒授权复核。大型View Host只做必要接线，未覆盖其他修改。37项定向前端测试、check与Rust check/严格clippy通过；fmt既有漂移保留。真实HTTP Host+生产Worker+Edge隔离页面已完整验证发现→加载→执行→展示，五类输出、4097宽PNG拒绝、源撤销清屏/取消共享及4个Blob URL全部释放；桌面1280x900明暗/390x844深色截图已实看，补拍稳定主题后控件可读，无横向溢出，无页面脚本错误，仅故意撤销时一次预期HTTP拒绝。

这不是原生GUI或DevTools算法接受；跨owner授权接力/确认保存、完整源scope/审计/幂等和其他OS继续待验。154项工具/fullToolsAccepted=0保持；逐项阻塞原因与重开条件继续按matrix。版本0.1.0不变；复用单target，build:local保留target/debug完整运行目录与EXE，不生成ZIP或新完整副本。使用测试自有复制夹具，提供方冻结包未修改。三个失败浏览器初始化/按钮定位记录均保留，与通过证据并列。

文档：[预览边界](E:/zicode-studio-desktop/docs/plugins/resource-output-preview.md)；[本轮阶段日志](C:/Users/ax2/Documents/技术博客/zicode-studio-desktop/iterations/resource-output-preview-2026-10-10/work-log.md)。

## 2026-10-10 资源跨工具授权基础

新增内部resource.transfer.draft1两步Host接口：准备无目标读取权；仅桌面明确确认后生成同runtime/session中目标插件/能力专属引用，16张/60秒票据，32条/128MiB配额，重复确认返回原引用、不重复登记。不可变Arc分块避免锁内复制大字节。显式祖先owner/proof贯穿读取、Worker运行和输出登记；源撤销/过期级联，双方撤权重授拒绝旧授权，未开放任意路径、Broker转授权或写盘。大型host_server.rs只增加路由与桌面白名单接线。

25项资源域测试通过（1 ignored另行显式执行），check/严格clippy通过，fmt既有漂移保留，frontend check/设计回归通过。0.1.0本地EXE fae1acb22439612428f31c0f42ca81fdd155dd27ae0773c36451e2623469d346实际专项通过：Studio自有源Worker生成300000字节原始输出→准备/确认→另一插件Worker消费；32KiB读回对照、Broker/未确认/owner覆盖拒绝、重复确认单记录、双方撤权重授拒绝、有效新来源撤销级联与独立目标输入成功。旧授权/配额/取消/断连/输出发布七边界和Edge预览同次回归通过。

当前是Host协议接受，尚未接入接收工具搜索/分页/确认与切换界面，非原生GUI、人类实际确认、真实DevTools算法或其他OS接受。正式resource.v1、跨会话、持久审计/幂等、确认保存与冲突恢复仍待。154条/fullToolsAccepted=0不变，资源类原因已更新为候选Host已验证而真实界面/正式协议/实包仍缺。单target缓存与完整target/debug/EXE保留，不生成ZIP。

文档：[跨工具候选](E:/zicode-studio-desktop/docs/plugins/resource-transfer-candidate.md)；证据：[阶段日志](C:/Users/ax2/Documents/技术博客/zicode-studio-desktop/iterations/resource-transfer-grants-2026-10-10/work-log.md)与actual-host-transfer-attempt1.json。goal active。

## 2026-10-10 资源转交界面

可信父级新增独立接收工具对话框，复用统一目录每页40项与选中后参数加载，不增加工具侧栏图标。共享检查/取消/确认与运行分开，复用类型表单和资源Worker；关闭/Escape/切换/迟到响应回收引用，执行中独立取消。结果授权每5秒复核，撤权清屏；固定超时/取消/授权提示，不自动重试。大型View Host仅必要接线，原740项工作树修改与冻结提供方包保留。

41项前端测试、7项目录测试、check/严格clippy通过，fmt既有漂移保留；全量typecheck仍仅Habits/Watch两项既有错误。当前0.1.0 EXE bb7ba977e23d5f75a9e10ce68d60f30d2dab376b86140d5d71782c65eddc5ed9 完成源码HTTP Host+生产Worker+Edge实际链路：源输出→目录→参数→取消确认不授权→明确共享不执行→独立运行→展示；false/0保留，目标撤权5秒内清结果、其他工具正常。旧资源生命周期、输出发布边界、跨owner授权和五类预览同次回归通过。1280×900明亮确认、390×844深色结果/撤权截图已实看：实色对话框、固定关闭、确认说明与结果可读，无横向溢出/错误覆盖；无页面脚本错误，两次故意撤权HTTP拒绝符合预期，5/5 Blob URL释放。

首轮接收夹具缺版本声明、早期拥挤布局和透明对话框的失败/截图均保留，修复后重跑。Browser plugin not available，沿用已有Playwright/Edge，非原生WebView或DevTools图片算法接受；确认保存、真实提供方实包/完整scope、多跳交互、正式协议/持久审计和其他OS仍待。154条/fullToolsAccepted=0保持。单target/已有Cargo缓存、完整target/debug与EXE保留，不改版本/发布/复制运行目录/生成ZIP。存储终态UnknownEntries=0；本轮保留明确失败23文件93029 B，未重试历史拒绝删除。详见[界面说明](E:/zicode-studio-desktop/docs/plugins/resource-transfer-ui.md)与[阶段记录](C:/Users/ax2/Documents/技术博客/zicode-studio-desktop/iterations/resource-transfer-ui-2026-10-10/work-log.md)。goal active。

## 2026-10-10 资源输出确认保存

新增内部resource.save.draft1与可信父级保存对话框：准备仅元数据，不写盘；用户确认后以生成名称写入当前项目.zicode/outputs，原始二进制与来源收据各自刷盘，不覆盖已有文件。票据60秒/最多16张，绑定源/祖先授权、项目位置及存储授权世代；重复确认核验字节和收据，不新增文件，用户编辑后拒绝重放。32MiB单资源、128目录/256MiB项目预算只限制新保存，不删除用户数据。大型View Host/HTTP facade只必要接线，新逻辑独立模块。

40项前端、31项资源域测试通过（1 ignored另行显式运行）；check/strict clippy/build:local通过，fmt既有漂移保留，全量typecheck仍仅Habits/Watch两个既有测试mock错误。0.1.0 EXE 5718a655be11cd311c0c78d0ddda5105e39a03ebb4f9a0b88ac4cde32d363b1a 完成真实HTTP源码Host+生产Worker+Edge：300000字节原始输出保存、同票据重放、用户编辑保留、Broker/路径覆盖/未确认拒绝、存储撤权重授/项目改变/祖先撤销拒绝，发布前两类撤权清理未发布字节且资源库锁可获取，独立新资源仍正常。浏览器发现→加载→执行→预览→取消保存无磁盘变化→确认保存精确PNG/来源→重放不增文件通过，跨工具接力/五类预览/撤权清屏同次回归通过。

1280×900明亮保存确认与390×844深色成功/撤权截图已实看：不透明对话框、路径换行、关闭/确认可见，无横向溢出/错误覆盖；无页面脚本错误，只有两次故意撤权的预期HTTP拒绝，5/5 Blob URL释放。Browser plugin not available，使用已有Playwright/Edge隔离生产模块页面；临时本机端口结束后关闭，未保留具体端口。不是原生WebView、人类文件体验或真实DevTools资源算法验收。

两次真实环境失败均为测试恢复/顺序问题：撤销required权限同时禁用插件；旧票据在授权世代变化后应先被拒绝，文件编辑断言需先测。仅修正Studio测试，失败日志/自有目录保留。提供方冻结包未改，154条状态/fullToolsAccepted=0保持。正式resource.v1、真实算法包/完整scope、二进制交付物索引与备份、任意目的地/覆盖冲突恢复、跨重启幂等/崩溃恢复、多跳流程和其他OS仍待。持续目标active。

单target/已有Cargo缓存，完整target/debug运行目录与EXE保留，版本不变，无新发布/ZIP/完整运行副本。证据见[阶段日志](C:/Users/ax2/Documents/技术博客/zicode-studio-desktop/iterations/resource-save-2026-10-10/work-log.md)、actual-host-resource-save-attempt3.json与browser-result-2026-10-09T21-57-53-384Z.json；协议见[资源保存候选](E:/zicode-studio-desktop/docs/plugins/resource-save-candidate.md)。最终存储统计另见阶段storage-after.txt和verification-summary.json。


## 2026-10-10 已保存插件文件库

交付物页面新增独立“已保存的插件文件”入口：按项目元数据搜索/40项分页，点击后核对来源记录版本/原始字节SHA-256并安全预览或明确下载，不新增工具侧栏图标，不复制原始文件到第二套索引。保存副本独立于源临时资源授权；当前交付物存储权限仍须有效，撤权5秒复核后清预览。选中预览位于列表上方，下载为正常状态提示；切换只重置自身组件，不重挂共享容器覆盖其他工具。大型Host facade只路由接线，ArtifactApp只必要组合，逻辑独立模块。

28项前端/5文件、36项资源域测试通过（1 ignored另行显式运行），check/strict clippy/local build通过，fmt既有漂移保留；typecheck仍仅Habits/Watch两个既有mock错误。当前0.1.0 EXE 5ea0dfe82bc8fef11409472ef6856c41977c21eaa6c9dd0f49f2ad842f268e67 的实际HTTP源码Host+生产Worker+Edge完整流程通过：发现→加载→执行→保存→项目库搜索→校验预览→原始PNG下载，字节完全一致、项目目录不增副本；同长度编辑保留/拒绝、收据替换拒绝、跨项目/Broker/路径覆盖拒绝、源撤销后批准副本仍可读、存储撤权清屏/重授恢复。旧资源生命周期/配额/取消/断连、输出发布/接力/保存/五类预览同次回归。

最终浏览器http://127.0.0.1:18508（临时端口已关闭），1280×900明亮预览、390×844深色下载/撤权截图已实看：无旧容器空白、路径换行/控件可读、预览靠前、无横向溢出/错误覆盖。页面脚本错误0，四次故意撤权/编辑HTTP拒绝符合预期，Blob URL 8/8回收。Browser plugin not available，使用已有Playwright/Edge隔离生产模块页面，非原生WebView/提供方算法或其他OS接受。

初次generic测试类型推断/可访问性/URL mock失败、早期验证容器空白、搜索过渡定位失败均保留。修正真实setTarget重挂风险并补其他活动工具容器回归；中间通过与最终通过分开，最终见actual-host-library-attempt3.json、browser-result-2026-10-09T22-31-46-962Z.json和verification-summary.json。

154条状态/fullToolsAccepted=0保持；18项资源工具加image-workflow的原因已按各自scope细化，新增[接口需求](E:/zicode-studio-desktop/docs/plugins/devtools-resource-library-gaps.md)，明确目录枚举、多文件/100项批量、图片预览像素差异、HTML/SQLite交付类型、持久记录/提醒等尚缺条件。未修改DevTools或冻结包、未发送跨会话消息。正式resource.v1、二进制备份/导入与统一交付物、持久副本重新授权给工具、原生下载/真实算法包/全scope/并发性能/其他OS仍待。

缓存/版本配置保持，完整target/debug和EXE保留，无ZIP/新发布/完整运行副本。前后存储扫描exit0/UnknownEntries=0：E:\zicode-studio-desktop\target 12919088 B/49文件；E:\zicode-studio-desktop\.cache 0 B/0文件；E:\zicode-studio-desktop\.cache\task-scratch 149714 B/37文件；E:\zicode-studio-desktop\site 0 B/0文件。E:可用空间观测变化-17440768 B，与逻辑字节分列；失败自有夹具保留37文件/149714 B，没有重试任何历史拒绝清理。持续goal active。

协议：[文件库候选](E:/zicode-studio-desktop/docs/plugins/saved-output-library-candidate.md)；证据：[阶段日志](C:/Users/ax2/Documents/技术博客/zicode-studio-desktop/iterations/saved-output-library-2026-10-10/work-log.md)。


## 2026-10-10 已保存结果作为工具输入

插件主视图可信文件选择区新增“从项目已保存文件选择”：按当前项目搜索/40项分页，只读元数据，选中后收起列表露出接收插件版本及确认。确认后读取收据版本和SHA校验原始字节，复用接收方runtime/session/capability绑定的临时资源上传；不会自动运行、不新增持久副本，取消/改选/销毁撤销临时授权。独立saved-output-picker模块，CapabilityGateway最小接线，上传增加所选摘要核对；未修改DevTools/冻结包。

37项相关前端测试、check和i18n检查通过；实际HTTP Host+已有生产Worker+Edge回归通过：生产输出PNG→用户保存→搜索/选择不读字节→明确确认→接收方临时快照→独立点击运行→另一个Worker返回received→取消撤权且保存文件哈希不变。实际完整资源/输出/保存/文件库回归同次通过，页面脚本错误0，5次预期HTTP拒绝，Blob URL 8/8回收。最终浏览器http://127.0.0.1:13781（已关闭），1280×900明亮确认/390×844深色结果截图已实看。初轮截图发现确认按钮被列表推到滚动区下方，改为选中后收起列表并重验通过；早期通过不作为最终UI接受。运行按钮为独立验证适配，非原生完整界面/提供方算法接受。

初轮一个切换用例错误要求已失效旧视图重启控件，改按实际宿主销毁旧视图验证不发布；失败记录保留。最终证据actual-host-attempt2.json、browser-result-2026-10-09T22-48-14-094Z.json、verification-summary.json。

该实现为可信父界面重新上传，非Host零复制导入/签名来源链；文件库读取完成后持有的内存快照不随之后的存储撤权回收，接收权限仍实时校验。无主视图工具入口、正式导入协议、二进制备份/导入、原生WebView/真实DevTools包/全scope/其他OS仍待。154条工具及完整接受0保持，goal active。详见[候选说明](E:/zicode-studio-desktop/docs/plugins/saved-output-input-candidate.md)。

没有版本变更/新发布/ZIP/完整运行目录复制，未改Rust/React，debug解析主动使用项目public，复用完整target/debug及原生产Worker EXE 5ea0dfe82bc8fef11409472ef6856c41977c21eaa6c9dd0f49f2ad842f268e67。前后存储扫描exit0/UnknownEntries=0：E:\zicode-studio-desktop\target 574246 B/10文件；E:\zicode-studio-desktop\.cache 0 B/0文件；E:\zicode-studio-desktop\.cache\task-scratch 0 B/0文件；E:\zicode-studio-desktop\site 0 B/0文件。E:可用空间观测变化-1466368 B，与逻辑字节分列；成功夹具按原有所有权检查清理，未重试历史拒绝清理。

[阶段记录](C:/Users/ax2/Documents/技术博客/zicode-studio-desktop/iterations/saved-output-input-2026-10-10/work-log.md)。


## 2026-10-10 工具目录资源工具统一入口

无主视图资源工具已接入生产工具中心：元数据搜索→按需加载Host资源profile详情→确认共享本机/已保存项目文件→类型参数→独立执行/取消→结果展示。无需提供方主视图或新侧栏图标；普通invoke不绕过资源权限。Host准备请求可选catalogRevision，目录入口始终绑定当前详情版本，身份→目录→身份复核，旧目录拒绝且不分配资源；执行前再次检查。独立JS runner/React桥复用资源模块，相同scope值/回调更新保留运行，真实session变化清理，子参数React root延后卸载避免父清理冲突。大型plugin-shell仅getTarget接线，其他逻辑独立。

88前端/18文件、7目录、36资源测试通过（1 ignored另行实际专项），check/strict clippy/local build通过；fmt既有漂移，typecheck仍仅Habits/Watch两个既有mock错误。当前0.1.0 EXE 9b4b27f75818f3896f3a181ba7c80dfdcf9d1fd6d38912ebbddca4e2f26186f3 的实际HTTP源码Host+生产Worker+Edge最终attempt4通过：生产ToolCenter发现→无主视图接收工具→项目PNG搜索选择不读字节→目录版本绑定明确共享→类型false/0参数→独立运行另一个Worker→received→取消撤权清屏且持久文件哈希不变；此前完整资源、输出、接力、保存、文件库/下载回归同次通过。新目录入口资源输出预览/保存/接力仅接线，尚未在该入口实际接受；不将旧主视图回归泛化为新入口接受。

最终浏览器http://127.0.0.1:65425（临时已关闭），1280×900明亮确认/390×844深色结果截图已实看；数值输入盒模型越界已修正并加入卡片边界检查，控件/路径可读，无框架覆盖/横向溢出。页面脚本错误0，5次预期HTTP拒绝，Blob URL 8/8回收。Browser plugin not available，已有Playwright/Edge隔离生产模块验证；不是原生完整应用、提供方算法或其他OS接受。

attempt1验证脚本重复变量（未生成浏览器收据）、attempt2旧标题定位超时、attempt3功能通过但窄屏越界均保留为过程证据；最终见actual-host-attempt4.json、browser-result-2026-10-10T00-44-44-062Z.json和verification-summary.json。两个失败自有夹具保留72文件/254267B，未重试历史拒绝清理。

构建将可信controller作为运行时模块引用，tool-center.js 42506 B，未把旧生成文件递归打包。沿用单target及Cargo缓存，完整target/debug与EXE保留，无新发布/版本变更/ZIP/完整运行副本。前后存储扫描exit0/UnknownEntries=0：E:\zicode-studio-desktop\target 14189435 B/81文件；E:\zicode-studio-desktop\.cache 0 B/0文件；E:\zicode-studio-desktop\.cache\task-scratch 254267 B/72文件；E:\zicode-studio-desktop\site 0 B/0文件。E:可用空间观测变化-875888640 B，与逻辑字节分列。static clippy本次91m24s后终结通过，未因耗时或容量清除可复用缓存。

154项逐工具状态及完整接受0不变，goal active。正式resource.v1/来源链、目录入口资源输出实际验收、原生WebView/真实DevTools包完整scope、二进制备份/导入与其他OS仍待。[候选说明](E:/zicode-studio-desktop/docs/plugins/directory-resource-tools-candidate.md)；[阶段记录](C:/Users/ax2/Documents/技术博客/zicode-studio-desktop/iterations/directory-resource-tools-2026-10-10/work-log.md)。
## 2026-10-10 目录入口资源输出补充验证

本次补齐目录入口的真实资源输出验证：生产ToolCenter搜索文件输出示例→按需详情→明确共享输入→独立生产Worker生成PNG→按需预览→保存预览取消不写盘→明确确认保存原字节→选取另一工具并填写false/0参数→确认共享后独立执行接收Worker→展示received→撤销源输入清除临时预览/结果而保留已批准磁盘副本。该目录路径没有提供方iframe。

实际HTTP Host专项1通过（52.32s），复用已验证且相关Rust源摘要一致的测试Host及当前0.1.0/Pi1.1.0 debug EXE 6c14d757c277b87040f7c98c592e4e8380368a0ef4536d4641f38a428844ba6b。生产UI/Worker实际行为通过，不等于原生完整WebView或提供方算法验收。最终页面http://127.0.0.1:41108已关闭；页面脚本错误0，5次预期撤权/文件变更HTTP拒绝，Blob9/9回收。

已实看1280×900明亮保存确认与390×844深色转交结果截图：对话框背景/正文/生成路径可读，false/0及接收结果可见，无框架覆盖或横向越界。本轮无需修改生产代码或重新构建，也没有修改冻结提供方包。证据：技术档案iterations/directory-resource-output-2026-10-10/actual-host-attempt1.json、browser-result-2026-10-10T01-02-39-225Z.json、verification-summary.json。此前“目录资源输出仅接线”属于历史验证边界，本条补充该入口接受证据，不改写历史记录。

154条工具状态及完整工具接受0不变。正式resource.v1与签名来源链、多输入/目录/批量、真实DevTools包完整scope、原生完整应用与其他OS仍待。

## 2026-10-10 工具详情异常隔离
独立React异常边界保留其他工具/目录，失败不自动重试；共享vendor补Component并增加回归。真实HTTP Host+生产Worker+生产ToolCenter故障注入通过，桌面/窄屏截图已实看。页面脚本错误0，预期React捕获日志1/预期HTTP拒绝5，Blob9/9回收。94项前端通过；typecheck仅既有Habits/Watch错误。最初vendor缺导出失败保留，最终attempt2通过。未新增原生EXE构建/版本/ZIP/完整运行副本，154项完整接受仍0。详见[说明](E:/zicode-studio-desktop/docs/plugins/tool-view-failure-isolation.md)及技术档案iterations/tool-failure-isolation-2026-10-10。

## 2026-10-10 Pi1.1.0真实DevTools链路
当前debug EXE保持6c14d757，单target编译新版Pi锁定测试Host一次，Inspect7/Transforms23基本操作与各10权限阶段通过；150旧缓存拒绝、11独立对照、50Worker回收/管道关闭。三个原始包13/493/797文件逐SHA通过。矩阵current证据更新，旧记录保留历史；154项状态及完整接受0不变。没有模型/原生界面/其他OS/签名生命周期验收。清理本轮两夹具被自动审批拒绝（无具体原因），实际删除0，6812396B/1346文件保留并给手工清单；不重试。详见[复验记录](E:/zicode-studio-desktop/docs/plugins/pi-1.1-devtools-acceptance.md)及技术档案iterations/pi-1.1-devtools-2026-10-10。

## 2026-10-11 资源调用状态与可信界面恢复

Studio 目录资源工具及跨工具接力现支持调用前捕获 Host 身份、执行请求实例校验、响应丢失后保留调用并显式核对。未知、活动或 Host 更换均不自动解锁；原 Host 匹配 finished 才允许用户发起新调用，明确原结果未恢复。没有自动保存/重试或向提供方 iframe 增加权限。

165项前端、42项资源Rust、严格静态与真实HTTP Host/生产Worker最终专项通过（13.67秒）；桌面/窄屏5张最终截图已检查。接力和目录各一次真实执行的成功响应被代理扣留，随后独立核对结束、没有额外执行或项目文件写入；未知记录和Host变化为代理注入的UI分支，不是完整原生重启验收。

154项工具矩阵/完整接受0不变。资源类尚缺一次性准入与延迟请求封存、控制器销毁及跨重启的调用恢复、原结果恢复、正式resource.v1及真实DevTools完整scope；Host责任由Studio继续推进，提供方无需因此修改既有Worker ABI。见[资源状态契约](resource-call-status.md)及技术档案iterations/resource-call-recovery-ui-2026-10-11/work-log.md。保持0.4.2，没有新安装包或ZIP，target净增5.03MiB，沿用既有缓存。

## 2026-10-11 Host一次性调用准入

新增Studio-only resource.call.admission.draft1候选：Host生成带前缀的调用凭据并绑定资源/输入摘要与完整scope；消费和恢复封存在同锁内互斥；已消费/封存/过期/淘汰的凭据不能再次执行，缺失凭据也不重新创建。活动恢复只设置取消标记，直到lease释放才确认结束；恢复接口有状态，不能称为只读查询。

46项资源Rust回归（含100轮消费/恢复竞态）及真实Host/正式Worker最终专项10.57秒通过，严格Rust静态通过。新接口只允许桌面身份，不读取文件/启动Worker来准备调用，不改变提供方ABI。当前目录/接力父界面尚未采用新接口，旧unknown限制、控制器销毁与跨重启恢复仍待；154项完整接受保持0。[契约](resource-call-admission.md)与技术档案iterations/resource-call-admission-2026-10-11/work-log.md记录边界与首轮夹具失败。


## 2026-10-11 一次性资源调用界面接入
目录与接力父界面已采用resource.call.admission.draft1：Host颁发凭据、一次消费、输入/资源快照、显式“停止并恢复调用”。恢复会封存未开始请求或请求取消，四类结果分别展示；原Host不符/无效证明继续限制再次运行，不恢复原输出、不自动重放/保存，旧iframe路径不变。
226项插件前端测试、check及真实HTTP Host/正式Worker+Edge最终13.25秒通过。目录和接力各扣留一次成功响应后恢复；先封存再投递迟到请求被真实Host拒绝且无新增Worker审计。6张1280×900浅色/390×844深色截图已检查；活动与Host更换为代理注入，非真实重启验收。
154项完整接受仍0。控制器关闭/刷新/跨Host重启的持久恢复、原输出恢复、正式resource.v1、真实DevTools全scope与其他OS仍待。版本0.4.2不变，无新应用构建/安装包。技术档案iterations/resource-call-admission-ui-2026-10-11记录原始失败和最终证据。


## 2026-10-11 本地调用恢复记录
目录与接力执行前先提交本地IndexedDB元数据，失败/满额/同工具存在待核对记录均不启动执行。工具中心可在关闭工具或同origin刷新后查找记录，显示应用与工具名称，显式封存/取消并验证原Host结束后移除；忘记记录需明确确认，不等于执行已结束。记录最多128条，不保留输入/输出/路径/凭据，不自动淘汰未确认记录。
324项插件与工具中心前端测试、check、类型检查及React构建通过。真实Host/正式Worker+Edge最终16.24秒验证了并发128上限、第二仓库实例读取、项目隔离、刷新后记录恢复、新执行被待确认记录阻止、显式恢复后用户新运行成功。没有自动重放或项目文件保存，11图留存，其中6张代表性桌面/窄屏图已实看。两次验证脚本断言错误保留，未放宽生产准入/权限或断言范围。
154项完整接受仍0。跨Host/换origin、原生进程崩溃与安装迁移、原结果恢复、正式resource.v1和真实DevTools全集仍待；本地记录不是持久执行收据。target净增0，保留失败夹具211,752B；版本0.4.2与正式安装包未变。见[恢复记录契约](resource-call-journal.md)及技术档案iterations/resource-call-journal-2026-10-11/work-log.md。

2026-10-11 补充：[三个实包间的文本接力](cross-package-transfer.md)完成真实Windows JSON/YAML/URL往返、明确确认和JWT输入业务失败后改选恢复；1来源invoke/5接力commit/0保存，双视口截图实看。仅限定样例，完整154接受仍0。

## 2026-10-15 图片工作流交接与当前边界

提供方报告 `image-workflow 0.10.0 / in-progress`，图片到文本的新接力 UI 在浅色/深色原生窗口验收通过。随后交付单 capability `com.zicode.devtools.image@0.1.1` unsigned directory，只包含 `devtools.image.resize`，不包含完整 `image-workflow`、流程实例/UI、裁剪/OCR/批处理等功能。Studio 将候选冻结到 `tests/fixtures/devtools-image-resize-candidate02/` 并按包外 receipt 核验通过；本机 Windows Debug EXE 的真实 HTTP Host 验收已通过：插件安装/目录发现、resource.read 授权、PNG WASI resize、派生输出登记与读回摘要验证，损坏图片安全失败且无输出。2026-10-16 又完成真实原生 Studio 窗口目录安装、权限门、工具发现/按需打开、资源确认、动态调用和2×1 PNG本机预览；“发送到工具”面板无兼容接收工具，未接力、未保存，界面截图未归档。另确认内置 OCR 不声明当前 WASI 资源输入profile，不能直接接收该派生图；原生 UI 损坏图失败恢复未验。签名包、接力保存、取消/撤权/并发、其他平台和完整算法范围仍待。完整图片流程和154项工具全接受都不成立；`fullToolsAccepted=0` 保持。详细证据见[图片接入记录](resource-image-resize-preview.md)与[图片接口需求](devtools-image-interface-requirements.md)。

2026-10-16 Host 后端补验：上述冻结图片候选的 PNG 输出，经 `confirmed=true` Host grant 交给独立 Studio-owned WASI conformance 接收夹具；接收端使用 `resource.wasi.input.draft2` 读回并校验 PNG 签名。图片插件对损坏图返回 `INVALID_IMAGE` 后，另一个 WASI 接收工具仍继续成功执行。真实 ignored Host/Worker 用例 1/1 通过。Studio 原生“发送到工具”目录仍没有另一个已安装 DevTools 接收包；本补验不改图片候选的签名状态，不增加 `fullToolsAccepted`，仍为0/154。详细过程及失败记录见[Host 接收端档案](../iterations/2026-10-16-host-resource-receiver.md)与[结果互通证据](tool-result-interoperability.md)。
## 2026-10-17 Inspect 0.1.1 审核目录

新候选 `inspect-0.1.1-candidate-01` 的外部收据与实际 606 个文件、2,319,279 字节逐项匹配；接收端独立重算目录索引通过。清单列出 8 个能力，快速 profile 提示无问题。它仍是无签名目录，Studio 未安装或执行此版本；正式包、Host/Worker/Pi 链路及完整 154 项范围均待验收，完整接受数保持 0/154。详见[只读接收记录](../iterations/2026-10-17-inspect-011-intake.md)。
## 2026-10-17 Inspect 0.1.1 实际 Host/Worker 执行

接收端在隔离 Windows Test Host 中使用真实生产 Worker，对新候选的 8 个能力逐项执行并与提供方样例精确比较，8/8 通过；无桌面令牌、非法 YAML、停用后调用边界均符合预期。外部候选和安装后的隔离副本各自匹配同一 606 文件收据与目录索引。矩阵五个来源工具指向该版本证据，颜色工具状态改为“已收到候选”。这仍是无签名开发目录，未验证 Pi、原生 Tool Center、正式签名生命周期或其他 OS，完整接受数保持 0/154。详见[阶段记录](../iterations/2026-10-17-inspect-011-host-worker.md)。
## 2026-10-17 Inspect 0.1.1 Pi/Broker 权限链

无签名 Inspect 0.1.1 候选在隔离 Windows Test Host 中由内嵌 Pi 1.3.0 经过 Broker 动态发现/加载/调用真实 Worker：8 个操作精确匹配，10 个权限与安装阶段通过，旧目录缓存拒绝 40 次、旧授权拒绝 24 次、独立工具对照 6 次，19 个 Worker 均关闭管道并回收。测试脚本的旧“两启动工具”假设与当前三工具 Broker 不符，首次两次失败证据已保留，修正后通过。正式签名安装、模型自主选择、原生 UI、完整输入/取消/接力以及其他系统待验，154 工具完整接受仍为 0。失败 scratch 的精确清理被自动审批拒绝，未绕过；见[阶段记录](../iterations/2026-10-17-inspect-011-pi.md)。
