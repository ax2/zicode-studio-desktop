# 浏览器独立开发与集成

[ax2/zicode-studio-browser](https://github.com/ax2/zicode-studio-browser) 维护 com.zicode.browser。

## 边界

- 子仓库负责 public/native/browser 下的浏览器界面、样式、测试、中文词条、Rust 书签与历史记录及其测试、页面捕获与阅读提取脚本。具体路径见 scripts/studio-app.mjs。
- 桌面端提供 public/native/studio-browser-sdk.js，保留 WebView2 引擎、原生窗口、Tauri 命令、配置与凭据、下载、跨应用协作及权限策略。应用声明的 SDK 接口版本必须与桌面一致。兼容的 SDK 修订版可以单独升级。
- 独立仓库运行 `bun install --frozen-lockfile` 后，`bun run dev` 使用内存数据，`bun run dev:native` 使用独立 SQLite 测试库。两者均使用离线模拟页面。真实网页和原生能力需要在桌面端验证。

## 桌面集成

在独立仓库更新 package.json，依次执行 `bun run verify`、`bun run test:native` 和 `bun run smoke:native`，提交并推送对应的 vX.Y.Z 标签。GitHub Release 发布成功后，主仓库定时检测稳定版，自动创建只包含锁文件的 PR，检查全部通过后自动合并。详见[应用恢复与自动升级](studio-apps.md)。

主仓库只跟踪版本锁和宿主代码，首次安装需要联网。在桌面仓库手动验证或更新可运行以下命令。

```sh
bun run apps:restore browser
bun run apps:verify
bun run apps:check browser
bun run apps:update browser
```

## Windows 本机 PDF 正文拖放

桌面仓负责本机 PDF 的独立阅读窗口和一次性读取。浏览器应用负责按顺序打开支持的文档，并合并显示无法打开的项目。日常验证先恢复锁定源包，在 Windows 上使用带 MSVC 的 Rust 工具链及 WebView2，运行以下检查。

```powershell
bun run vitest run public/native/browser/browser-tab-activation.test.js public/native/browser/browser-document-content.test.js
cargo test --locked --manifest-path src-tauri/Cargo.toml --bin zicode-studio-desktop pdf_drop
cargo test --locked --manifest-path src-tauri/Cargo.toml --bin zicode-studio-desktop local_pdf_surface_receives_shell_drops -- --ignored --nocapture
```

最后一项在隐藏窗口和临时配置中加载合成 PDF，并使用 Windows Shell 文件对象检查正文的接收接口。阅读器只在可见时观察本机 PDF 控制器下的浏览器子窗口。切换标签或关闭视图时，宿主撤销自己的接收目标，已开始的拖放也会失效。普通网站沿用 WebView2 的文件输入行为。

要用鼠标复验系统落点，在单独的 PowerShell 窗口设置 `$env:STUDIO_PDF_DROP_EXPLORER = '1'` 后重跑最后一条命令。左侧为 Windows 资源管理器控件和四个临时样例，右侧为桌面宿主的真实阅读器。每轮限时七分钟，窗口标题提示下一步。

1. 从左侧把第一行 HTML 拖入 PDF 正文中央。程序检查一次性读取，并切换到普通网页后返回 PDF。
2. 从列表空白处框选四行，从第一行拖入同一位置。程序核对顺序、支持范围、原 PDF 的渲染及重复读取拒绝。
3. 在右侧本机网页上点击「选择文件」，从系统临时目录中选择日志提示的 `01 HTML.html`。页面只检查文件名与掩码路径，不提交文件。确认日志中出现两条正文接收记录和一条普通文件输入记录。网页文件框的拖入行为另行记录，不能用选择器的结果替代。

完整桌面验收还要检查应用标签和反馈。使用隔离配置与自建样例，避免接触个人资料。

1. 从资源管理器把 PDF 拖入浏览器，确认正文已渲染。把单个 HTML 拖到正文中央，核对新增预览，再切回原 PDF。
2. 将 Markdown、未知扩展名和 TXT 一起拖入正文。支持的项目按接收顺序打开，失败项有名称提示，原 PDF 标签仍可返回。再次拖入单个文件确认仍能接收。
3. 核对地址栏和标签栏仍能打开文档。切到自建普通网页，验证原有文件上传操作，网页不接收 Studio 的本机读取凭据或完整路径。
