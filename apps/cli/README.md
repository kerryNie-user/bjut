# BJUT 命令行客户端

`bjut` 直接调用两个 Rust SDK。使用前无需启动桌面服务、安装网页依赖或配置本机数据库。

## 在仓库根目录构建

```bash
cargo build --locked --release -p bjut-cli
./target/release/bjut --help
```

Windows 对应的程序为 `.\target\release\bjut.exe`。下文将可执行文件简称为 `bjut`。开发时也可直接用 `cargo run --locked -p bjut-cli -- grades` 运行命令。

## 账号和访问方式

已在桌面端设置账号时，交互式查询优先使用对应服务的账号。桌面应用可以关闭。CLI 每次调用自行登录，退出后丢弃会话 Cookie。`bjut login` 只验证登录，查询前可以省略这一步。

| 操作 | 命令或选项 |
| --- | --- |
| 离线检查选择 | `bjut account --service my --json` 的 `selected` 表示已有账号选择。此命令不显示账号、不解锁密码，也不验证登录是否有效。 |
| 使用桌面账号 | `bjut mail inbox --desktop`。未配置或无法读取时会报错。脚本需要显式指定 `--desktop`。 |
| 临时使用其他账号 | `bjut login --manual --service my`。隐藏输入，保留桌面端的选择。支持 `jwglxt`、`my`、`network`、`learning`、`webvpn`。 |
| 保存 CLI 专用凭据 | `bjut login --service my --save`。macOS 和 Windows 使用系统凭据库内的 `cn.bjut.cli.*` 独立条目。 |
| 使用 CLI 专用凭据 | `bjut mail inbox --saved` 只提示输入 MY 账号。删除时在系统凭据管理器中移除对应 CLI 条目。 |
| 从管道读取凭据 | `--credentials-stdin` 读取账号和密码两行。与 `--saved` 一起用时只读账号。避免把密码写入命令、日志或历史记录。 |
| 校外访问 | 使用桌面账号时先尝试直连，需要时读取同一账号已启用的 WebVPN 凭据。手动登录可加 `--webvpn`，按提示输入票据。学习通单独连接。 |

桌面账号选择功能只读已有设置，无需新建数据库。若需完全移除 SQLite 依赖，在构建时加 `--no-default-features`，再用交互输入、管道或 CLI 专用凭据登录。

## 查询命令

| 命令 | 说明 |
| --- | --- |
| `bjut grades` | 读取成绩。`--rankings` 额外查询预览和正式排名。 |
| `bjut timetable --term 2026-2027-1` | 读取指定学期课表。省略学期时按教务系统可用信息查询。 |
| `bjut exams` | 读取当前考试安排，可指定 `--term`。 |
| `bjut classrooms` | 查看有效日期、校区编号、楼宇和节次。 |
| `bjut classrooms --date 2026-09-07 --campus 1 --first 1 --last 2` | 按实际开放日期和编号替换示例参数。支持 `--end-date`、`--building` 和 `--kind`。未能从预约记录确认的教室单列。 |
| `bjut mail inbox` | 列出各邮箱收件箱首页摘要。用 `--mailbox 编号 --start 20` 从第 21 封开始读取。不会自动标为已读。 |
| `bjut network status` | 只检查联网状态，不读取账号，不自动认证或切换 Wi-Fi。默认自动识别可能访问公共连通性探测地址。已知环境可指定 `--portal campus` 或 `--portal dorm`。 |
| `bjut network billing` | 使用网络自助服务账号读取余额、流量和已订购套餐。 |
| `bjut learning courses` | 使用学习通账号列出课程，独立连接学习通。 |

## 查收和下载附件

先用 `bjut mail inbox --desktop --json` 查看邮箱编号和当前页的邮件编号。下面的占位符请换成自己选中的编号。下载需要同时传入附件编号与目标路径。命令不更改已读状态，目标文件已存在时会终止操作。

```bash
bjut mail attachments --desktop --mailbox 邮箱编号 --message 邮件编号 --json
bjut mail download --desktop --mailbox 邮箱编号 --message 邮件编号 --attachment 附件编号 --output ./资料.pdf
```

用 `bjut mail sent --desktop --json` 查询已发送文件夹。查看其中的附件时，两条附件命令都加 `--sent`。处理历史邮件时，沿用列表的 `--start` 偏移量。支持单个不超过 32 MiB 的可识别普通附件，超大文件、外部链接和未识别的附件请进入完整邮箱查看。

## 从命令行发信

下面的示例只在本机校验输入，返回 `"sent":false`。预检不会联网，也不会上传附件。可用 `--draft 路径` 从 UTF-8 文件读取同样的 JSON。

```bash
printf '%s\n' '{"to":["reader@example.invalid"],"subject":"资料","text":"示例正文"}' | bjut mail send --desktop --json
```

`cc` 和 `bcc` 接受地址数组，`attachments` 接受本机文件路径数组。每次最多 10 个附件，合计不超过 10 MiB。绑定多个邮箱时，用 `sender` 明确指定发件地址。若标准输入已用于传递凭据，邮件内容须用 `--draft` 提供。

实际发送前核对地址、主题、正文和附件。为本次发送在 JSON 中加入独立的 UUID 字段 `requestId`，明确授权后再加 `--confirm`。CLI 在 `~/.bjut/mail-receipts` 保存摘要和状态。相同请求已经成功时返回 `alreadySent`，不会重复提交。结果不明时先核对已发送文件夹，勿换编号自动重试。

## 脚本调用

`bjut grades --json` 把结果写入标准输出，错误对象 `{"code":"…","message":"…"}` 写入标准错误。成绩、课表和邮箱摘要属于个人信息，请限制输出文件的读取权限。

| 退出码 | 含义 |
| --- | --- |
| 0 | 命令执行成功。网络状态还需查看 `state` 字段。 |
| 2 | 命令参数或输入格式错误 |
| 3 | 认证、凭据库或交互错误 |
| 4 | 网络不可达、连接变化或传输中断 |
| 5 | 上游返回格式变化 |
| 6 | 结果不完整、结果待核实或其他错误 |

收到 `INCOMPLETE_RESULT` 时，标准输出仍保留已成功读取的数据。缺失的排名为 `null`，原因见 `rankingErrors`。成功查询到的空排名为 `[]`。若只有个别邮箱读取失败，该邮箱的 `inbox` 为 `null`，`error` 给出原因。遇到网络或身份变化时应重新查询。
