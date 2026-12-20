# Windows 浏览器扩展原型

2026 年 12 月 7 日 · [Issue #20](https://github.com/ax2/zicode-studio-desktop/issues/20)

## 当前决定

Windows 继续使用现有 WebView2 和独立的浏览器引擎适配器。Studio 内置浏览器仍沿用 Wry 0.55.1 默认关闭扩展的设置。下一个集成验证使用独立用户数据目录和自有扩展，保留日常浏览数据原位。[Studio 引擎](../../src-tauri/src/browser/engine.rs) · [Wry 0.55.1 选项](https://github.com/tauri-apps/wry/blob/wry-v0.55.1/src/lib.rs)

## Windows 实测

在私有桌面运行独立 .NET WebView2 宿主，用虚拟主机映射加载合成网页。Manifest V3 夹具只有一个指定路径的内容脚本，作用是改变 DOM 标记。宿主关闭 WebView2 消息与宿主对象，没有 Studio Host、Pi、登录态或日常资料。

| 检查 | WebView2 158.0.4370.61 结果 |
| --- | --- |
| 安装和列出 | 同一配置中按扩展 ID 找到新扩展，安装后为启用状态 |
| 页面范围 | 匹配路径出现 DOM 标记，同源的其他路径无标记 |
| 配置隔离 | 同一用户数据目录的另一具名配置查不到该扩展，匹配路径也没有标记 |
| 禁用、启用和移除 | 各次导航观察到标记消失、恢复、再消失，移除后列表也找不到该 ID |
| 扩展开关关闭 | 安装返回 `0x80070032`，该配置未出现夹具扩展 |

通过回执 SHA-256 为 `F4FE5003071EAA377921D7194FFEC5E153E0912A251D03BFDAACE4BCFF1CE61E`。首次探针因 x64 进程加载 x86 loader 而失败，随后换用相同 SDK 版本的 x64 loader。第二次探针发现初始有两个条目，最终用新增扩展 ID 和页面行为判断，避免把初始条目计入结果。

## 存储、扩展页面和退出复测

2026 年 12 月 19 日，用已安装的 WebView2 159.0.4402.55 和 .NET Framework SDK 1.0.2903.40 复测。运行[独立探针](../../scripts/probes/webview2-extension/run.ps1)需要 Windows x64、PowerShell 7 和已有的可信 SDK 目录。该目录下应有 `Microsoft.Web.WebView2.Core.dll` 和同版本的 `runtimes/win-x64/native/WebView2Loader.dll`。

```powershell
pwsh -NoProfile -File scripts/probes/webview2-extension/run.ps1 -Sdk $sdkDirectory
```

脚本只复制仓库自有夹具和指定 SDK 的运行库至全新的 `.cache/task-scratch/20/<GUID>`。四个隐藏宿主依次运行，各自等待 `BrowserProcessExited` 报告 `Normal` 后返回。每阶段有依赖消息循环的 30 秒计时器。外层脚本另限每个宿主进程 45 秒，超时只终止本次启动的探针宿主。失败保留临时资料和分阶段日志，全程成功后清理本次临时目录。

| 阶段 | 观察 | 宿主总耗时 |
| --- | --- | --- |
| A 首次安装 | 安装前合成页无标记。按 ID 列出新扩展，内容脚本首次读到空存储，再写入 `saved`。同源其他路径没有标记 | 8,991 ms |
| 独立资料 B | 同一扩展 ID 首次读取仍为空。禁用后标记消失，重新启用读回 B 的值，移除后列表和页面均无该扩展 | 10,501 ms |
| A 重启 | 保持启用，`chrome.storage.local` 读回 A 的值。再执行禁用、启用和移除 | 9,709 ms |
| A 移除后重启 | 原扩展 ID 不在列表，匹配页面未出现标记 | 7,773 ms |

宿主直接导航到自有 `popup.html`，页面读到内容脚本写入的值。`chrome.action.getTitle` 返回声明标题，`getPopup` 与 `chrome.runtime.getURL` 一致，`getManifest` 返回的权限列表仅含 `storage`。未验证原生工具栏弹出行为。一次在扩展页面停留时直接禁用后，下一次导航未完成预期跳转。探针改为先回到合成页再禁用，连续两轮四进程验证通过。实际管理入口应覆盖关闭活动扩展页的处理。

各阶段回读 WebView2 消息和宿主对象开关均为关闭。夹具未申请 `nativeMessaging`，宿主没有注册原生消息、Studio Host 或 Pi。该结果仅覆盖独立探针，无法证明第三方扩展在生产宿主中的权限边界，也无法判断旧版 Studio 退出超时原因。普通 Studio 配置保持关闭扩展，管理入口由 [#1516](https://github.com/ax2/zicode-studio-desktop/issues/1516) 跟踪。

## 退出与同源资料隔离复核

2026 年 12 月 20 日，复用以上运行时和 SDK。两个独立目录访问相同的合成站点，首次读取 localStorage 均为空，分别写入 A 和 B。重新打开 A 以及移除扩展后重启 A 均读回 A。扩展存储仍单独核对。四阶段依次耗时 10,206、5,627、11,434、9,122 ms。每次均在关闭控制器后核对对应浏览器进程 ID 的正常退出事件，确认消息循环返回和父窗口释放，再由外层检查进程退出码与日志。

独立负向测试以仅休眠的合成宿主代替探针，45 秒后报告超时且保留最后一条输出。另一个合成宿主直接返回 0，也因缺少浏览器退出和窗口释放记录被拒绝。真实 WebView2 复测未复现旧超时，无法据此推断旧超时的唯一原因。

Studio 的 [浏览器运行时](../../src-tauri/src/browser/runtime.rs) 在应用退出时释放引擎，再注销[资料进程观察器](../../src-tauri/src/browser/native_profile_lifecycle.rs)。同一资料重开有进程退出等待，但应用退出路径本身不逐个等待 Normal 事件。本探针独立运行，未测 Studio 全进程退出、真实扩展权限或第三方接口。生产扩展开关保持关闭。

## 接入边界

- Microsoft 的 Profile API 从本机解包目录添加扩展，按配置保留安装状态，也不复制源文件。改动目录内容可能使已安装扩展被移除。安装确认、目录保护和更新后的权限重审需要由 Studio 管理。扩展图标和弹窗需要产品提供入口。[WebView2 Profile7](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2profile7)
- 如果同一 WebView2 环境正在运行，改变扩展开关后复用其用户数据目录会导致初始化失败。实验配置应有独立目录，启用与撤销动作需要可回滚。Wry 0.55.1 的 `with_extensions_path` 没有向调用者报告逐项异步安装结果。正式安装界面需要根据 WebView2 回调确认成功和失败。[WebView2 扩展开关](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2environmentoptions6) · [Wry 适配代码](https://github.com/tauri-apps/wry/blob/wry-v0.55.1/src/webview2/mod.rs)
- CEF 提供另一套 Chromium 嵌入方案，切换需要承担宿主集成和运行时维护。Chrome Native Messaging 可用于外部浏览器扩展与注册的本机宿主通信。MCP 适合授权工具接入。三条路线分别解决引擎替换、外部浏览器协同和工具协议，现阶段继续复用 WebView2。[CEF](https://github.com/chromiumembedded/cef) · [Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) · [MCP 安全最佳实践](https://modelcontextprotocol.io/docs/2025-11-25/tutorials/security/security_best_practices)

## Studio 集成验收

在独立 Windows Studio 配置中复测列表、启停、移除和重启恢复，记录异步失败反馈及扩展目录变更后的行为。再验证实际 Studio 浏览页和扩展无法越权访问 Studio IPC、Host、Pi、其他配置及本机资料。原型只验证了上述 WebView2 API 和合成内容脚本，生产 Studio 隔离、真实扩展及扩展商店兼容性仍待验收。[Studio 浏览器权限实现](../../src-tauri/src/browser/windows_policy.rs)

## Windows 原生引擎退出复测（#20）

独立扩展宿主和 Studio 原生引擎探针分别验收。后者使用普通浏览器配置，扩展保持关闭。用同一个回环站点及独立的临时资料运行 browser-engine-probe 的 first、second 两阶段。每阶段同时检查报告、进程退出码、45 秒超时和第二个回环端口的请求计数。仅报告写出不能判定通过。

2026-12-20 复测中，修复前首次报告通过但进程超过 45 秒未退出。探针现按 Studio 的顺序在 UI 线程释放控制器和 WebView2 事件订阅，之后再结束事件循环。首次和重启分别在 5247、8055 毫秒内返回 0，两个资料的同源存储分离并分别持久化。消息正控收到 1 条，关闭后 3 次尝试收到 0 条，第二个端口未收到请求。将 A 页标题元素改为错误的选区文本、将报告目标占为目录，两种负例均返回 1。

这些结果只覆盖原生引擎探针。实际 Studio 启用扩展后的权限和整机退出仍需单独验收。

## Studio 原生引擎的受控扩展检查（#20）

Windows 开发环境在仓库根目录运行以下命令。复用项目已有的 Cargo 缓存和 WebView2 运行时，无需安装扩展到个人浏览器。

```powershell
cargo +nightly build --locked --offline --manifest-path src-tauri/Cargo.toml --bin browser-engine-probe
bun scripts/probes/webview2-extension/native.mjs
```

该阶段只在 Windows Debug 验收程序中开放。普通浏览器配置仍默认关闭扩展。测试使用固定的 Manifest V3 内容脚本和后台 Service Worker，仅申请 storage 权限，在临时回环站点核对匹配页和非匹配页。加载后从 WebView2 的异步回调取得扩展 ID，后续始终按此 ID 操作。新资料可能带有其他扩展，不能假设列表为空，也不能直接操作第一项。

- 首次加载读到空白存储并写入标记。第二份独立资料访问相同网址时没有该扩展，也不应收到脚本标记。
- 内容脚本在异步调用前写入等待标记，停用、移除和不匹配页面只要观察到脚本启动就会失败。匹配页须通过 `chrome.runtime.sendMessage` 收到后台回复。后台通过 `onMessage` 核对自身扩展 ID 和合成网页来源，再通过 `chrome.storage.local` 读回固定值。首次加载和重新启用均要求回执中 `workerReply` 为真。
- 第一轮停用后重新导航，检查标记消失。第二次启动先检查停用状态，再启用并读回原标记。移除后检查扩展 ID 消失且脚本不再执行。第三次启动再次核对移除状态。三个阶段使用同一资料、同一扩展 ID 和三个不同的 WebView2 浏览器进程，重新打开前核对清单及脚本内容。无标记检查观察 1.5 秒。
- 查询原生配置时同时检查 WebView2 网页消息和宿主对象开关。检查页面、内容脚本和后台是否暴露 Tauri 接口、桌面身份或 Studio Host 请求适配器。只判断接口是否存在，不发送凭据。每个异步操作等待至多 10 秒，每次启动限时 45 秒，只有报告通过且退出码为 0 才成功。
- 成功后在 `.cache/task-scratch/browser-p0/` 留下小型 JSON 回执，清理本次创建的临时资料。失败时保留现场供检查。

此阶段使用 Studio 原生引擎和隐藏测试窗口。它没有连接真实 Host 或 Pi，也没有验证第三方扩展、商店分发、安装版管理入口或 Windows 系统重启。独立 SDK 探针的重启结果单独记录。
