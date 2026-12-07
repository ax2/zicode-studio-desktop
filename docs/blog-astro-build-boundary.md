# Windows Astro 构建执行边界

[#776](https://github.com/ax2/zicode-studio-desktop/issues/776) 的 Windows 技术验证已通过自有 Markdown 样站。博客 Host 已接入原生执行路径，Studio 的用户界面仍待在 Windows 候选中验收后启用。

## Windows 探针结果

环境为 Windows 11 26H2 build 26300.10075、Node 22.20.0。每次探针创建独有临时 AppContainer，启动前从系统进程令牌和 Job Object 查询验证受控进程，结束后注销临时配置。AppContainer 未获网络能力。Node 与清单内文件位于任务临时目录，现有 Windows 根目录和用户目录的权限未修改。[Microsoft AppContainer 隔离](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation)

| 核验 | 结果 |
| --- | --- |
| 固定执行文件和工作目录 | Native 入口用绝对路径启动已核对摘要的 Node，Node 报告的执行路径和工作目录与测试快照一致。 |
| 文件权限 | Node 读到获准输入，写入批准的输出。对只读来源及外部私有测试文件的写入、对外部文件的读取均返回 `EPERM`。 |
| 环境 | 只传显式列出的 Windows 启动参数和指向测试目录的环境变量，父进程设置的合成私密变量未传入。 |
| 网络 | Node 实际尝试连接任务专用回环监听器并报告连接失败，监听器收到零连接。 |
| 子进程和取消 | 无 Shell 的固定 Node 子进程启动成功，仍无法读取外部私有文件。关闭专用 Job 后实测父子均退出。 |
| 更严格的文件隔离 | 普通 AppContainer 可以读取显式授权给所有应用包的合成文件。当前 Node 在 LPAC 下因 Winsock 初始化错误 10107 退出，未开始执行脚本。 |

Node 的默认主入口解析会尝试读取父卷的路径元数据。普通 AppContainer 在保留符号链接解析方式的 Node 标志下通过；此方式要求 Studio 在建立输入清单和快照时拒绝符号链接及 Windows 重解析点。

## 自有 Astro 样站构建和发布回读

用 Bun 1.4.3 准备官方 Astro 5.16.6 的 287 个软件包，关闭安装脚本。首次依赖准备超时，重试复用已下载的缓存。锁文件 SHA-256 是 `60E11541198EADF5EC16034E81DAB08921A2480855FBAB09863449273CA2EBD5`，与此前已核对的锁相同。原生 esbuild 版本为 0.25.12，Vite 为 6.4.6。[Astro 5.16.6 官方包元数据](https://registry.npmjs.org/astro/5.16.6) · [Astro 使用 Bun](https://docs.astro.build/en/recipes/bun/)

Node 22.20.0（libuv 1.51.0）与 Node 26.13.1（libuv 1.52.1）在 AppContainer 中都能直接或用继承的标准句柄启动 esbuild。为子进程创建管道时，两版的探针都停在 `spawn()`，实际 Astro CLI 同样在执行站点配置前超时。libuv 1.53.0 增加了 AppContainer 管道命名空间支持。使用 Bun 作为运行时复验时，管道传输和 esbuild 版本读取均成功。[Microsoft AppContainer 管道约束](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-createnamedpipew) · [libuv 1.53.0](https://github.com/libuv/libuv/releases/tag/v1.53.0) · [Node 的 libuv 升级 PR](https://github.com/nodejs/node/pull/66282)

复用本机共享工具链的 Windows x64 Bun 1.4.3，复制到本轮隔离目录，SHA-256 为 `095DB4ABAE203D42F29FDEC26DA4A882FCDE6333CDD84E40C0C7828C0CF543F6`。在零网络能力的普通 AppContainer 内执行官方 Astro CLI，使用 `--no-install` 禁用自动安装。启动前绑定专用 Job，实测原生 esbuild 出现在同一 Job。仅给本轮独立沙箱的包 SID 授予入口所需的路径权限，依赖和运行时只读，写入局限在站点快照和测试临时输出。自有配置执行时，对原稿外部文件的读写、对依赖的写入均返回 `EPERM`。父环境的合成私密值未传入，回环监听器收到零连接。退出后临时配置注销成功。

样站在快照内使用本地 tsconfig，将 Astro 与 Vite 的缓存移到可写的快照目录。样站关闭 Vite 依赖预打包，启用保留链接路径方式，建立快照前拒绝重解析点。此前实测默认 tsconfig 搜索与 Vite 的部分真实路径查找会触及未获准的父目录或卷根。Astro 的默认缓存会尝试写入只读依赖目录。样站配置保留了这些权限限制。[Astro cacheDir](https://docs.astro.build/en/reference/configuration-reference/#cachedir) · [Vite resolve.preserveSymlinks](https://v6.vite.dev/config/shared-options#resolve-preservesymlinks)

官方 CLI 返回 0，生成首页、Markdown 文章页和静态 CSS。CSS 与输入逐字节一致，原始样站和 10,562 个依赖文件的摘要均保持不变。随后用生产本地发布模块对这份输出另行确认。取消写入 0 文件，确认后逐字节回读全部 3 个生成文件。验证在独立 Windows 探针中完成，Studio 界面发起构建仍待实现。

## 博客 Host 支持范围

1. `prepareAstroBuild` 使用本机原生选择器选定离线工具链目录，目录包含 `bun.exe`、经验证的 `bun.lock` 和实际 `node_modules`。Host 校验 Bun、官方 Astro CLI 与原生 esbuild 文件摘要，拒绝重解析点，记录全部所选依赖的逐文件内容摘要。确认展示依赖目录、文件数、树摘要和锁文件摘要。树摘要绑定用户审核的本机副本，发行方完整性证明目前覆盖固定锁和三项固定入口。
2. Host 支持 `astro.config.mjs` 的静态模式，以及 `site`、`base`、`trailingSlash`。快照只复制核对过的配置、`src` 和 `public`。TypeScript 配置限 Astro 自带模板，也可使用默认严格模板。原站点的缓存、依赖、凭据环境文件和 Git 元数据留在快照外。站点 JavaScript 在沙箱中执行，未支持的集成、服务端适配器和自定义路径会结束本次构建。[Astro CLI](https://docs.astro.build/en/reference/cli-reference/#astro-build)
3. 构建和发布分别确认。构建运行在无网络能力的独立 AppContainer 和 Job 中，依赖和运行时只读，取消时结束 Job。Astro CLI 从快照的固定站点根读取相对路径 `.studio-astro.config.mjs`。已审核的静态资源与输出放在同一任务目录下，资源只读，Bun 无需访问任务目录外的父目录。Job 退出后，由 Host 核对并收存产物，再走现有本地发布确认。普通 AppContainer 仍能读取系统显式授权给所有应用包的文件。更严格的 LPAC 需单独验证 Bun、Astro 和 esbuild。
4. Windows 候选需要运行 `real_verified_windows_astro_build_and_local_publication`，验证生产 Host 的真实执行、文件和网络限制、输出与再次确认发布。累计实证目前包含独立探针及生产发布模块的样站回读。正常 Studio 界面、真实站点配置和远端发布仍待验收。
