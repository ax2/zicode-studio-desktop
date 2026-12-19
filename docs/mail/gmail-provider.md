# Gmail provider for the built-in mailbox

## Windows 普通安装配置

以下步骤适用于包含「Gmail OAuth 客户端设置」的 Studio 版本。v0.8.0 尚无此入口，请使用包含 [#872](https://github.com/ax2/zicode-studio-desktop/pull/872) 的后续版本。需要一个启用了 Gmail 的 Google 账号、Google Cloud 项目和可访问 Google 授权页面的浏览器。首次使用需要自己配置桌面 OAuth 客户端。

### 在 Google Cloud 创建客户端

1. 登录 Google Cloud Console，创建或选择一个项目，在 API 库中启用 **Gmail API**。确认后续 OAuth 客户端也创建在同一个项目中。[Gmail API 配置](https://developers.google.com/workspace/gmail/api/quickstart/python)
2. 打开 **Google Auth Platform → Branding**。如果尚未配置，按页面提示填写应用名称、支持邮箱、目标受众和联系邮箱。个人自行使用时可评估 Google 的 Personal 模式，该模式只允许创建项目的 Google 账号授权，现有 External 或 Internal 项目无法切换到该模式。[Google Auth Platform 设置](https://support.google.com/cloud/answer/15544987)
3. 如果选择 **External** 并保持测试状态，在 **Audience → Test users** 中加入实际登录 Studio 的 Gmail 地址。企业或学校的 Workspace 账号还可能受管理员的应用访问设置约束。[配置授权同意屏幕](https://developers.google.com/workspace/guides/configure-oauth-consent)
4. 对于需要在 **Data Access** 中声明授权范围的项目，加入 `https://www.googleapis.com/auth/gmail.readonly` 和 `https://www.googleapis.com/auth/gmail.send`。Studio 首次登录只请求读取权限，用户之后选择「授权 Gmail 发信」时才请求发信权限。Google 将前者列为受限范围、后者列为敏感范围，面向其他用户公开使用时应按 Google 的要求核对审核条件。[Gmail 授权范围](https://developers.google.com/workspace/gmail/api/auth/scopes)
5. 打开 **Google Auth Platform → Clients → Create Client**，应用类型选择 **Desktop app**，填写名称并创建。创建时在本机妥善保存完整的客户端 ID 和客户端密钥。Google 对新客户端通常只在创建时显示完整密钥，遗失后需按其客户端密钥管理流程处理。[创建桌面客户端](https://developers.google.com/workspace/gmail/api/quickstart/python) · [管理客户端密钥](https://support.google.com/cloud/answer/15549257)

External 测试状态下，Google 对包含 Gmail 范围的测试授权及刷新令牌设置七天有效期，过期后需要重新授权。Google 的 Personal 模式规则不同。授权失败时也请核对目标受众、测试用户和 Workspace 管理员设置。[Google 受众与测试状态说明](https://support.google.com/cloud/answer/15549945)

### 在 Studio 中配置并验证

1. 在工具中心搜索并打开「邮箱」，添加 Gmail 账号并输入准备授权的完整 Gmail 地址。选择该账号，展开「Gmail OAuth 客户端设置」。
2. 将客户端 ID 和客户端密钥输入对应字段，点击「保存 Gmail 客户端设置」。两项会保存在当前 Windows 用户的系统凭据库，按 Studio 资料库、工作区和邮箱账号隔离。请在本机输入，不要把密钥发到聊天、Issue 或提交到 Git。保存操作本身不会打开 Google 授权页面或发送邮件。
3. 点击「登录 Gmail 以阅读邮件」，在浏览器中选择与 Studio 邮箱地址一致的账号并完成 Google 授权。返回 Studio 后点击「从服务器刷新」读取收件箱，点击「刷新 Gmail 标签」读取标签。退出并重新打开 Studio 后，可再次刷新以检查已保存的授权是否恢复；离线状态下可读取此前保存的邮件。
4. 需要发送时，点击「授权 Gmail 发信」并完成额外授权。新建并保存一份草稿，点击「核对并发送」，核对发件账号、收件人、主题、正文和附件，最后由用户选择「确认发送邮件」。验证时可由用户自行决定是否发送到自己的测试邮箱，再在 Gmail 的「已发送」和收件箱核对。
5. 需要移除客户端配置时，展开相同设置并点击「移除 Gmail 客户端设置」，确认后删除该账号在本机保存的客户端配置。断开 Gmail 是单独操作，会移除本机授权并尝试向 Google 撤销。更换客户端 ID 或移除配置后，如界面要求重新连接，请重新授权。环境变量中仍有有效配置时，移除账号专用设置后会回退使用环境变量。

Google OAuth 的授权流程通过系统浏览器和临时本机回调完成，Studio 校验登录的 Gmail 地址与本地账号一致。若选择错误账号，请返回 Studio 并重新连接。若授权取消或网络失败，可保留草稿并重试。发送结果未知时，请先检查 Gmail「已发送」，Studio 不会自动重发同一草稿版本。[Google 桌面应用 OAuth](https://developers.google.com/identity/protocols/oauth2/native-app)

真实 Google 账号的登录、发送、重启恢复与公开 OAuth 审核仍在 [#116](https://github.com/ax2/zicode-studio-desktop/issues/116) 跟踪；本说明提供用户自行配置和验证的操作步骤。

The trusted workspace window calls `mail_gmail({accountId, request})`. The Host derives the workspace from its own window binding and resolves the selected Gmail account from the local accounts database. It never accepts a profile directory, arbitrary API server, account address, authorization callback or access token from this command. Gmail is separate from Pi model settings.

## Desktop OAuth client

Enable the Gmail API in the Google Cloud project, configure the OAuth consent screen and register a **Desktop app** OAuth client. In the Gmail account's OAuth client settings, enter the client ID and secret. Studio stores them together in the system credential vault, scoped to the profile, workspace and account. Changing the client ID requires reconnecting the account. The same settings panel can remove the saved client configuration; disconnecting removes the account's refresh grant separately. Existing installations may still provision `STUDIO_GMAIL_CLIENT_ID` and `STUDIO_GMAIL_CLIENT_SECRET` to the Studio process when no per-account configuration exists. Do not put values in Git, logs, issues or test fixtures. Missing configuration is reported before opening the authorization browser.

A person presses Connect to open Google's consent screen in the OS browser. A short-lived local callback checks the exact Host, path and state. A PKCE S256 verifier is retained only inside the Host. Studio verifies the authenticated Gmail address matches the local account. The refresh token and granted scope metadata are persisted in the system credential vault, keyed separately for profile, named test profile, workspace and account. Anonymous isolated profiles cannot access this vault. Reauthorization and disconnect leave saved drafts untouched.

## UI contract

| Request kind | Input | Result / effect |
| --- | --- | --- |
| `status` | — | Local credential status and granted `read`/`send` flags; no network. |
| `configureClient` | `clientId`, `clientSecret` | Validates and saves the account-specific desktop client in the system credential vault. Returns the resulting local grant status. |
| `clearClient` | — | Removes the account-specific desktop client from the system credential vault and returns the status using any valid environment fallback. |
| `connect` | `send: false` for reading, `true` to also request sending | Waits for explicit browser approval. Returns granted capabilities, never sends an email. |
| `cancel` | — | Cancels an outstanding authorization or Gmail list refresh. A cancelled request cannot write credentials or replace the cached page. The previous page remains available while the user retries. |
| `disconnect` | Optional `clearCache` | Removes the local refresh grant, requests revocation and reports whether Google confirmed it. Cached mail is cleared only when requested; drafts stay on this device. |
| `list`, `cachedPage` | `cursor: null` or a previous token, `limit: 1..30` | Inbox metadata, subject/from/date, snippet and next cursor. Only `list` contacts Google; cache miss returns null. |
| `read`, `cachedBody` | `id` from the list | Returns cached message content and attachment metadata. The UI renders allowed HTML without sender attributes or external resources. Only `read` contacts Google. |
| `send` | `draftId`, exact saved `revision`, `confirmed: true` | Only after showing the exact saved recipient, subject, content and attachment list to the user. Request uses the same account-scoped durable draft. |
| `delivery` | `draftId`, `revision` | Local attempt status, possible server message ID, or null. Never resends. |

`gmail_reauthorize` requests a new login; `gmail_permission_denied` may require explicit additional consent. `gmail_draft_changed` means reload and re-review. `gmail_attempt_already_recorded` means inspect delivery history instead of retrying. Before the single send request, the Host records the exact draft revision as unknown in a SQLite transaction. Timeouts, ambiguous server errors and interruption retain that state. A new, explicitly reviewed draft revision is required for a new attempt. Google accepting a message does not prove delivery to the recipient.

UI integrations must key asynchronous view results by account and generation, clear old content on switch, represent unconnected and uncached states distinctly, and never send as a continuation of authorization. List/body caches are local data in the selected profile (not encrypted by the credential vault).

## Verification boundary

Protocol tests bind only to loopback, use ephemeral OAuth credentials and synthetic messages, and override transport endpoints only inside Rust tests. A real Google test-user run and any external OAuth review are separate prerequisites to declaring Gmail publicly usable. No real account is used by CI.

References: [Google desktop OAuth](https://developers.google.com/identity/protocols/oauth2/native-app), [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes), [Gmail sending](https://developers.google.com/workspace/gmail/api/guides/sending).

## 邮箱面板

在邮箱应用中选定 Gmail 账号后，默认只读本地连接状态与收件箱缓存。点击“登录 Gmail 以阅读邮件”才会请求 Google 授权；首次连接不请求发信。用户可取消登录、重新连接或断开连接，切换账号后不显示旧账号迟到的正文。点“从服务器刷新”读取在线邮件，离线阅读不会后台获取追踪图片或 HTML。

需要发信时，先单独授权发信、保存草稿，再核对发件账号、收件人、完整主题与正文，最后点击确认发送。授权完成不会衔接发送。桌面调用丢失回包时，界面仅查询本地投递记录；状态未知时引导先查看 Gmail 的“已发送”，不自动重投。公开分发及真实收发仍需完成上述 Google 测试账号和 OAuth 应用条件。

### 收件附件预览

Gmail 和阿里邮箱在正文前列出附件。点击文件旁的「预览附件」可查看不超过 1 MiB 的 UTF-8 文本、PNG 或 JPEG。文本中的 HTML 和网址作为文字显示。图片在本地解码后显示缩略图，原图最长边上限为 4096 像素，总像素上限为 400 万。以 IMAP 读取时，预览入口还会检查服务端报告的传输大小。正文下方的「返回附件」可跳回附件区。

Windows 还可预览 1 MiB 以内的 PDF。系统在内存中将前 6 页以内的内容转成静态 PNG，最长边 1024 像素，合计最多 4 MiB。阅读区不会加载 PDF 原件，也不能点击文档内的链接。翻页无须重新下载。预览不完整、加密、损坏或系统无法渲染时，可使用「下载附件」另存完整文件。

关闭预览或切换账号后，即使先前的读取完成，内容也不会出现在当前邮件中。
