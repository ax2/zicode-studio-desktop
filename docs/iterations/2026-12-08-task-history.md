# v0.8.8 · ZiDevTools 任务历史检查

在插件管理安装 `task-history-0.1.0-candidate-01`，核对并授予文件读取权限。到工具中心搜索「ZiDevTools 任务历史检查」。选择一份 ZiDevTools v1 任务历史 SQLite 静态副本，确认共享，点击执行。

结果显示完成、失败和取消的数量，以及总耗时和单次最长耗时。耗时以毫秒表示，按十进制完整输出。单份静态副本最多 128 KiB、1000 条记录。任务名称、路径及单条记录不会出现在摘要中。插件只读取本次确认的副本，源文件保持原样。

## Windows 验收

- 冻结候选 8 件、907,942 字节。目录索引 SHA-256 为 `922c583accea3aca4ff2a7fb472fe1f154a2c4df42dad70f63e03c51c1b3e7b5`，WASM SHA-256 为 `1e90aa21ff2462c9bc9e0e4edc0c10853ef38cb5679afe79d58a3373dadc1887`。提供方源码提交 `1b427378d1c8bdbc0673cff2d0b8f8397946eba7`，候选使用现有 SQLite 浏览器的只读快照处理。 [冻结包](../../tests/fixtures/devtools-windows-file-tools/task-history-0.1.0-candidate-01) · [逐件收据](../../tests/fixtures/devtools-windows-file-tools/task-history-0.1.0-candidate-01-verification.json)
- Windows Worker 通过 14 项合成正反例，覆盖无记录、三种终态、1000/1001 条边界、超大耗时精确计数、错误状态及时间、其他版本或错误表结构、WAL、损坏和超限文件、错误能力及多余输入。随后用同一源码链接 Windows 原生适配器，复用现有 SQLite 3.46.0 静态库。14 项结果逐一与已冻结的 Worker 输出一致，原件保持。冻结时 Worker 回执和后补双执行器回执的 SHA-256 分别为 `eda231607be73d5b2ce13cd2422ac93f105ef4118a49bdf1a4424025533117b6` 和 `110e86d7745e363cb3b2cdba487a1d23e602e29c1fccfece1d593c108448c390`。
- Windows v0.8.5 候选 `0706fed33f59c42ec92b6dbe48b1a4712f0a3542` 在独立资料首装和重启通过。从普通工具中心选择真实合成文件后，执行仍需单独确认共享。实际 Worker 两次均返回三种状态各 1 条、累计 79 ms、最长 40 ms。撤权会禁用执行并清空结果，原件摘要保持。文件由自动化注入普通文件输入。桌面回执 SHA-256 为 `c1fd59dab36107996d33717a6e5fe8f82667aca8c97102108960a1f009645ad6`。

Windows 系统文件对话框、独立版的实时任务、进度、取消操作和记录管理继续由 [#29](https://github.com/ax2/zicode-studio-desktop/issues/29) 跟踪。
