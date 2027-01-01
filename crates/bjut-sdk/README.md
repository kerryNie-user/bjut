# bjut-sdk

Rust 客户端提供北京工业大学教务、MY 门户、邮箱、网络自助服务和可选的 WebVPN 访问。创建客户端时只校验配置。只有调用服务方法时才会发起请求，调用方自行决定如何提供凭据、保存结果和安排同步。

## 从独立程序读取成绩

假设调用项目和本仓库位于同一个父目录，仓库目录名为 `bjut`。在调用项目的 `Cargo.toml` 中加入以下依赖，按实际位置调整 `path`。

```toml
[dependencies]
bjut-sdk = { path = "../bjut/crates/bjut-sdk" }
tokio = { version = "1", features = ["macros", "rt-multi-thread"] }
```

下面的函数可以直接放入调用项目。传入的用户名和密码仅用于本次登录，函数返回原始成绩记录。

```rust
use bjut_sdk::{BjutClient, Config, Credentials, Result, jwglxt::Grade};

pub async fn grades(user: &str, password: &str) -> Result<Vec<Grade>> {
    let client = BjutClient::new(Config::default())?;
    let session = client.jwglxt().login(Credentials::new(user, password)).await?;
    session.grades().await
}
```

[完整示例](examples/grades.rs)包含 Tokio 入口、隐藏输入和离线响应。以下两条命令均在仓库根目录执行。第一条只使用合成数据，第二条会提示输入真实凭据并访问教务系统。

```bash
cargo run --locked -p bjut-sdk --example grades --features test-support
cargo run --locked -p bjut-sdk --example grades
```

## 选择服务

| 入口 | 返回内容与用法 |
| --- | --- |
| `client.jwglxt().login(credentials)` | 得到 `JwglxtSession`。`grades()` 保留数字分数和文本成绩。`rankings()` 分别返回预览和正式排名的查询结果。 |
| `session.timetable(term)`、`session.exams(term)` | `Some("2026-2027-1")` 指定学期。传入 `None` 时，课表按教务页面发现学期，考试按页面当前学期查询。 |
| `session.plan(None)` | `groups()` 列出培养方案分组，`courses(id)` 读取对应分组课程。 |
| `session.classrooms()` | 用 `options()` 获取校区、楼宇、类型和日期范围。`search` 保留排除已知冲突后的候选。`availability` 将缺少预约记录的候选单列为 `unknown`。`schedule` 读取单间占用表。 |
| `session.enrollment()` | 只读教学班查询。按 `index → tab → roster → list` 读取。首次从 1 开始，后续使用返回的游标，进度通过回调提供。 |
| `client.my().login(credentials)` | 得到 `MySession`。可读取 `balance()`、`mailboxes()` 和各邮箱的 `inbox()`。 |
| `client.network().probe(hint)` | 传入 `Environment::Campus`、`Dorm` 或 `Unknown`。先查看 `status()`。只有确认门户等待认证时才能显式调用一次 `authenticate`。 |
| `client.network().login(credentials)` | 登录网络自助服务。`billing()` 返回余额、订购和流量，`plans()` 返回套餐与修订标识，`devices()` 返回在线设备。 |

### 选路与会话

默认使用 `AccessPolicy::DirectOnly`。教务站点和请求超时由 `Config` 指定，超时范围为 1 至 300 秒，默认 20 秒。校园服务直连会探测物理接口并使用绑定的 DNS 和连接。自定义教务站点必须使用 HTTPS，只能指定有权接收凭据的可信站点。

需要 WebVPN 时给依赖添加 `features = ["webvpn"]`，同时将 `Config.access` 设为 `AccessPolicy::Auto`。调用 `client.webvpn().begin()` 获取交互入口，由宿主完成浏览器登录。`finish(owner, ticket).await` 会核对票据归属。将会话交给 `with_webvpn`，或通过 `with_gateway_provider` 延迟授权。探测直连失败才会请求授权。校园网和宿舍网门户始终直连。

每次服务登录都有独立 Cookie 会话。网络变化时调用 `client.network_changed()`，重新登录后再读。多客户端需要共享探测结果时，通过 `with_routes` 注入同一组 `Routes` 与 `Connectivity`。可用 `InterfaceProvider` 提供宿主筛选过的物理接口。共享探测结果不会共享登录 Cookie。

### 邮件和有副作用的操作

`my.mail(id).await` 只接受当前门户列出的邮箱编号。`inbox(start)` 和 `sent(start)` 使用从 0 开始的偏移量，每页 20 封。`mailbox.read(&page, id, false)` 只读正文。传入 `true` 时，仅对该会话收件箱中的未读邮件尝试同步已读状态。

`Draft` 可带最多 10 个附件，总计不超过 10 MiB。`prepare(draft)` 校验发件身份并上传附件，`send(self)` 消耗准备好的发信请求。

回复时将新正文放入 `Draft.text`，用 `reply_to_id` 指定原信。需要引用历史邮件时，调用 `mailbox.prepare_with_history(draft, &history).await`。`history` 按从新到旧的顺序存放 `ReplyQuote { attribution, text }`，最多 32 层。两项都使用纯文本，SDK 会转义特殊字符并生成带彩色竖线的嵌套 HTML 引用。传入空列表时，邮件与 `prepare(draft)` 一样按纯文本发送。正文和历史合计以及生成的 HTML 各自不得超过 512 KiB。

收件时，`attachment_count` 表示服务端报告的数量，`attachments` 列出能直接下载的普通附件。仅需列表时，可调用 `mailbox.attachments(&page, id).await`。使用同一个 `Mailbox` 取回的 `Page` 和附件编号下载文件，列出或下载附件均不改变已读状态。

```rust
use bjut_sdk::{Result, my::mail::{Attachment, Mailbox, Page}};

pub async fn download(
    mailbox: &Mailbox, page: &Page, message_id: &str, file_id: &str,
) -> Result<Attachment> {
    mailbox.download_attachment(page, message_id, file_id).await
}
```

返回值包含清理过的文件名 `name` 和文件字节 `data`。单个附件上限为 32 MiB，调用方选择保存位置。超限或缺少有效编号时，可通过 `into_browser_url(self)` 进入完整邮箱。跳转链接含临时身份信息，不应写入日志或存储。

变更套餐时使用刚取得的 `PlanOptions.revision` 和显式确认。下线设备时使用 `devices()` 返回的设备标识。需要轮换同一账号的登录会话时，可通过 `login_in` 复用 `AccountScope`，换号前调用 `revoke()`。收到 `ErrorKind::OutcomeUnknown` 后先核对已发邮件、套餐或设备状态。不要自动重复提交。

## 错误与测试

用 `Error::kind()` 区分输入错误、认证失败、额外验证、会话过期、网络变化、上游格式变化和未知操作结果。`code` 可用于稳定分支。例如 `JWGL_SESSION_EXPIRED` 表示已登录会话返回了登录表单，`CAPTCHA_REQUIRED` 表示需要人工验证，`ACCOUNT_MISMATCH` 表示无法核实教务身份。缺少排名、预览无权访问和成功返回空表有不同含义，调用方应分别处理。

`test-support` 只用于测试。`transport::Fixture` 可在内存中校验请求并返回模拟响应。常规构建无需启用此特性。本仓库使用[项目许可](../../LICENSE)，本地路径依赖无需发布到注册表。
