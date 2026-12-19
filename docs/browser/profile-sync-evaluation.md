# 浏览器书签与配置跨设备同步评估

Windows 已支持手动配对、传输选中的书签和三项浏览器设置。实际操作和验收范围见[Windows 手动配置传输](#windows-手动配置传输)。下文的多设备方案与本机原型用于评估后续能力。最初的设计核对基于 `840805af5d4e9a4abdfae1997d430e8e5101e968`。[需求 #768](https://github.com/ax2/zicode-studio-desktop/issues/768)

## 现有 Windows 数据边界

- Studio Host 管理书签、文件夹和顺序。书签 HTML 导入会分配新 ID，适合人工交换。同步应沿用 Host 的稳定书签和文件夹 ID，保留同网址的不同书签及空文件夹。现有配置备份 v2 仅允许 `userAgent`、`searchEngine` 和 `verticalTabs`。搜索和布局为 `null` 时按目标设备继承本机默认值。全局 Studio 启动形态、代理、历史、站点权限等留在本机。同步应继续严格检查版本、字段和类型，在写入前校验树结构。[书签存储](https://github.com/ax2/zicode-studio-desktop/blob/840805af5d4e9a4abdfae1997d430e8e5101e968/src-tauri/src/browser/bookmarks.rs) · [HTML 交换](https://github.com/ax2/zicode-studio-desktop/blob/840805af5d4e9a4abdfae1997d430e8e5101e968/src-tauri/src/browser/bookmark_html.rs) · [配置备份](https://github.com/ax2/zicode-studio-desktop/blob/840805af5d4e9a4abdfae1997d430e8e5101e968/src-tauri/src/browser/profile_settings.rs) · [全局启动设置](https://github.com/ax2/zicode-studio-desktop/blob/840805af5d4e9a4abdfae1997d430e8e5101e968/src-tauri/src/browser/store.rs)
- 常规浏览器按配置 ID 使用单独的 `browser/profiles/<id>/engine`，隐私窗口使用独立临时引擎目录。WebView2 可在用户数据目录中保存 Cookie、DOM 存储、缓存、站点权限、历史和密码数据。同一目录下的控件可共享浏览状态。应把引擎目录和凭据存储整体排除在同步范围之外，并让引擎目录留在本机。Windows 用户和进程的权限隔离由系统另行提供。Studio 禁用普通表单自动填充。WebView2 关闭密码自动保存后，仍可能使用该目录中已经保存的值。[Studio 引擎目录](https://github.com/ax2/zicode-studio-desktop/blob/840805af5d4e9a4abdfae1997d430e8e5101e968/src-tauri/src/browser/mod.rs) · [隐私目录](https://github.com/ax2/zicode-studio-desktop/blob/840805af5d4e9a4abdfae1997d430e8e5101e968/src-tauri/src/browser_private.rs) · [Studio 权限验证](../iterations/2026-11-18-browser-permission-defaults.md) · [WebView2 UDF](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/user-data-folder) · [WebView2 密码保存设置](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2settings4)
- Windows 上已有隔离资料实证。#766 通过系统选文件和另存对话框验证了书签审阅、取消、双配置隔离及导出后回读。#767 验证了配置备份、选择恢复字段、重启持久化及双配置隔离，并用合成输入验证了凭据和代理字段被拒绝。真实账号登录、线上同步及密码隔离仍需各自的验证。 [#766 Windows 回执](https://github.com/ax2/zicode-studio-desktop/issues/766#issuecomment-7485213365) · [#767 Windows 回执](https://github.com/ax2/zicode-studio-desktop/issues/767#issuecomment-7485499508)

## 建议行为

1. **显式配对。** 同步组在每台设备上映射到一个本地配置，本机配置 ID 和 WebView2 目录保持各自独立。所有者核对设备指纹并批准范围。设备用独立签名密钥证明授权写入，签名覆盖同步组、设备、操作、当前成员版本和预期数据版本。成员版本在增减设备时更新，数据版本每次成功写入都递增。接收端先校验身份、成员版本、字段范围和预期数据版本，再写入。签名仅认证请求；生产传输和内容加密另行设计。 [Ed25519 签名标准](https://www.rfc-editor.org/rfc/rfc8032.html)
2. **冲突先审阅。** 用共同基线、当前已提交版本和离线草稿做三方合并。不同书签或不同配置字段的改动可以独立合并。对同一字段的不同改动、删除与编辑、并发移入不同文件夹或位置，列出两边的值和位置，交由用户选择。采用端到端加密时，由客户端解密和合并，服务端只验证成员授权并在预期版本匹配时写入密文。提交前重新检查最新版本及文件夹的父子关系、循环和顺序。若共同基线已过保留期，保留本地草稿并引导审阅导入。
3. **撤权控制未来访问。** 移除设备后推进成员版本，旧签名和离线队列无法继续读写。仍获授权的设备刷新成员状态；被移除设备须重新配对。已下载的副本及本机站点登录仍由各设备控制。若部署端到端加密，撤权后为后续快照轮换加密密钥。
4. **恢复只恢复内容。** 所有者预览历史书签与配置，使用预期当前版本显式确认。成功时追加一个新版本；若确认期间发生新写入，则重新预览。恢复内容不改变成员资格，已经撤权的设备保持撤权。损坏或不兼容的版本在写入前拒绝，保留恢复前的版本供后续查看。

## Windows 手动配置传输

普通浏览器的「浏览器配置同步」可在两个浏览器配置之间手动传输三项预设。分别选择本机配置，交换公开配对码，核对另一台设备显示的完整指纹并在两端批准。发送前勾选设置并审阅值和目标配置，接收时再次审阅将改变的设置并批准。Windows 隐私窗口没有这个入口。

签名身份和内容密钥交换各用独立的密钥。Windows DPAPI 分别保护两份私钥，Studio 由会话两端的密钥交换结果为每份传输码派生独立内容密钥，并认证源配置、目标配置、配对版本和传输序号。设置和接收序号在同一 SQLite 事务更新。撤销会使本端的旧传输码失效。请在两个设备上分别撤销，离线设备之间没有自动撤权通知。已应用的本地设置由用户保留。

书签传输使用当前窗口的书签库。旧设置配对仍可使用，传输书签前需要在双方各自要用的窗口重新配对。发送和接收都可逐项勾选。选中的书签会带上所需的父文件夹，空文件夹也可单独选择。发送会去除网址的查询参数和片段，预览会显示实际发送的网址。每次最多传输 128 个条目（含父文件夹）和 32 KiB 数据。

收到的书签按原有标识和相对顺序追加，现有条目保持原样。分批接收同一文件夹中的条目时，若上级文件夹的标识、名称和归属均与本机一致，则沿用本机文件夹及其位置。接收预览会标出重复条目和文件夹冲突，并禁止选择这些条目。已有且一致的上级文件夹本身无法重复选择，其中的新条目仍可选择。预览后书签库变更时，须重新审阅。当前流程需要手动交换配对码和传输码，不会自动同步多个设备。版本冲突合并和历史恢复由 [#1014](https://github.com/ax2/zicode-studio-desktop/issues/1014) 跟踪。

### 设备丢失或同步身份不可用时

- 仍有可用设备时，先在该设备撤销丢失设备的配对。离线撤销只影响本机，无法远程清除对方已收到的副本。重新配对前核对新设备的完整指纹和目标配置。
- 本机同步身份缺失或无法读取且界面提示恢复时，在当前窗口选择正在使用的配置，审阅受影响的配置数量。确认重建会更换本机同步身份，清除共用该身份的全部配对和书签授权，作废旧审阅。原有本地书签和浏览器设置保留。每个配置都需要重新配对。[身份重建实现](../../src-tauri/src/browser/profile_sync_identity.rs)
- 全部设备失效且没有可用身份时，无法通过旧配对码恢复原身份或解开旧传输。可在新设备建立新身份，再从独立保存的书签 HTML 和设置备份恢复已有内容。没有留存的内容无法从配对关系找回。

### 两份合成资料验收

[#1013](https://github.com/ax2/zicode-studio-desktop/issues/1013) 使用 [Windows 候选 50488948850](https://github.com/ax2/zicode-studio-desktop/actions/runs/50488948850)（源码 `59d0b9fd`）的完整解包目录。在同一台 Windows 机器上分别启动两个隔离实例，确认指纹和配置 ID 均不同。通过 WebView2 操作内置配对与撤权对话框，通过原生接口验证传输和回读。

1. 核对双方完整指纹与配置 ID。未勾选确认时无法批准，取消后配对状态不变。拒绝自配对、错误指纹、未确认、已取消或重复使用的审阅。
2. 传输标签布局、搜索引擎和 User-Agent。接收预览不写入，批准后只应用选中的字段。发送端从三条书签中选择两条，接收端仅批准一条，重启后仍只有这一条。拒绝错误版本和已应用的传输。
3. 生成待接收的传输后关闭发送端，在接收端批准撤权。重启接收端，旧传输被拒绝，已接收的书签与设置仍在。发送端再次启动时仍需单独撤权。
4. 传输文本未命中抽查的合成字段明文，两端应用日志未命中测试书签、测试 User-Agent 或凭据及引擎资料相关标记。此次只使用合成资料，未测试真实账号、两台物理设备或正式安装流程。

## Windows 候选内的配对与撤权资源

先按候选流程验证安装器来源和摘要，再从同一安装器解出完整运行目录。使用独立确认的 40 位提交号、同次构建的 `receipt.json` 和解包目录中的 `zicode-studio-desktop.exe` 路径运行只读检查。无需启动应用或替换模块。

```powershell
node scripts/verify-windows-candidate-frozen-source.mjs $approvedSha $receiptJson $extractedStudioExe
```

核对结果中的 `browserSync`。脚本从 EXE 旁的 `public/` 读取九个模块，对照冻结提交中的 Git 对象，分别记录源码和打包文件的 SHA-256。`exact: false` 只允许整份文件转换为 Windows CRLF 换行，其他字节变化、缺失文件和链接会使检查失败。此命令只核对指定资源和冻结输入，安装器来源与解包目录的对应关系仍由候选流程确认。

安装版启动验收的 `-CheckFrontend` 另行比对同组文件与 Host 实际响应的字节和类型。双资料验收应直接使用候选自带的撤权界面，检查取消保留配对、对端离线时明确批准本机撤权、重启后仍拒绝未完成传输且已接收内容保留。两台独立设备由 [#1015](https://github.com/ax2/zicode-studio-desktop/issues/1015) 跟踪。

## 早期多设备原型和生产门槛

```powershell
node --test scripts/probes/browser-profile-sync-768.mjs
```

Windows Node v22.20.0 通过 7 项检查。用例覆盖所有者显式授权和配对证明、篡改与重放拒绝、独立书签及配置字段合并、同属性与删除／编辑冲突、兄弟位置冲突、撤权后的排队读写与旧成员版本拒绝、撤权前已取得的副本仍可读取、按当前版本确认恢复且成员资格保持，以及凭据字段、整目录和含用户信息的 URL 拒绝。冲突用例通过显式选择快照并提交预期版本完成。

原型用内存中的明文快照演示签名、成员版本和数据版本语义。网址仅用 `.invalid`，查询参数及片段在合成夹具中拒绝。实际浏览器资料和服务均在回放范围之外。该原型没有覆盖 Windows 手动传输的加密、持久化和真实双机交互。丢失所有获授权设备后如何重新证明所有权，属于身份恢复设计，当前快照恢复只处理书签和配置内容。

真实 HTTP(S) 书签的标题、路径、查询参数和片段仍可能包含敏感信息。首次同步和调整范围时应预览即将同步的具体书签，支持逐项排除，按明确规则对选中项脱敏，并从诊断记录中排除原始标题和 URL。后续引入自动同步服务时，还需确定服务端可见范围和设备丢失后的恢复方式。Windows 手动传输已使用 DPAPI 分别保护两类私钥。上线前验收两台独立设备的离线重连、重复请求和中断恢复、撤权后的读写拒绝、版本冲突以及恢复后的数据完整性。 [Windows DPAPI](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata)
