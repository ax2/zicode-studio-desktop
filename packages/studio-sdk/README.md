# 桌面的 Studio SDK 适配

第一方可信应用使用的生命周期接口。createStudioApp 接受打开命令及 React 视图工厂。宿主负责路由和容器，应用在切换目标时重新取值，移动容器时复用 React 根，销毁时释放组件及事件。Invoke<Request> 约束应用发给宿主的请求，不授予任意 Tauri 调用能力。

桌面通过 frontend/src/studio-sdk.ts 暴露当前版本的共享能力。TypeScript、esbuild 和 Vitest 都把 @zicode/studio-sdk 指向这一适配器。独立应用将相同模块名映射到本地开发适配器，核心模块从 [Studio SDK](https://github.com/ax2/zicode-studio-sdk) 的正式发布包按锁恢复。React 由宿主提供。应用源码不得导入兄弟仓库或读取桌面凭据。

当前接口为 `1.0.0`。SDK 修订版本由[版本锁](../../studio-sdk.lock.json)固定。运行 `bun run sdk:restore` 按[映射](../../studio-sdk.files.json)恢复，`bun run sdk:verify` 核对缓存与本地文件。接口变更需要同步评估桌面和应用适配器。参见 [博客试点](../../docs/studio-blog.md)、[邮件](../../docs/studio-mail.md)、[备忘](../../docs/studio-notes.md)、[视觉中心](../../docs/studio-visual-assets.md)、[浏览器](../../docs/studio-browser.md) 和 [工具中心](../../docs/studio-tools.md)。

工具中心使用 `@zicode/studio-sdk/tools`。桌面在 `frontend/src/studio-tools/` 转接共享的查找、收藏、保存、授权界面、图片和下载接口。资源执行留在桌面端，独立调试通过已核验的开发样例或内存适配器验证输入输出。

原生 JavaScript 浏览器通过 public/native/studio-browser-sdk.js 适配 SDK 1.0。宿主提供本地化、界面工具、输出网关和窗口接口，应用使用 setupBrowserApp 注入 invoke、listen 与 nativeWindow，保留 renderContent、canDeactivate、deactivate 和 finishWindowWrites 生命周期。独立调试使用隔离实现。
