# Rust 客户端与桌面服务

[设计规范](README.md) · [账号与数据](data.md) · [访问线路](network.md)

查询成绩有三个入口。网页把请求交给本机的 `bjut-server`，由后端决定是否同步、保存记录并比较变化。命令行 `bjut grades` 直接在当前进程登录和查询。独立 Rust 程序也可以创建 `BjutClient`，登录后调用 `session.grades().await`。三者共用 [教务协议实现](../crates/bjut-sdk/src/jwglxt)，只有桌面服务会更新本机成绩库。

## 代码放在哪里

| 位置 | 负责的内容 | 调用方 |
| --- | --- | --- |
| [bjut-sdk](../crates/bjut-sdk/README.md) | 教务、MY 与 CAS、邮件、校园网和宿舍网、网络自助服务、可选 WebVPN，按会话管理 Cookie | 桌面后端、CLI、独立程序 |
| [chaoxing-sdk](../crates/chaoxing-sdk/README.md) | 学习通登录、课程、章节、资料树、任务和文件流，独立建立会话 | 桌面后端、CLI、独立程序 |
| [bjut-profile](../apps/profile/src) | 本机数据目录、系统凭据读写、服务账号选择与换号检查 | 桌面后端、启用 `desktop-profile` 的 CLI |
| [bjut-server](../apps/grade-archive/backend/src) | 本地 HTTP API、SQLite、缓存、联系人备注、后台任务、通知、文件和安装更新 | 桌面网页、定时任务、系统事件 |
| [bjut-cli](../apps/cli/README.md) | 命令参数、终端交互、可选的系统凭据保存、文本与 JSON 输出、退出码 | 终端、脚本 |
| [独立网络工具](../packages/network) | 原有 Node.js 命令、网页、自动登录和系统适配，沿用该目录的许可 | 独立安装的用户 |

Cargo 工作区在[根目录](../Cargo.toml)统一锁定依赖。桌面与 CLI 各自依赖两个 SDK。两库互相独立，均可单独被外部 Cargo 项目引用。两个库默认都关闭测试响应功能，BJUT 的 WebVPN 需额外开启 `webvpn` 特性。

## 桌面账号与命令行

在桌面端选择 MY 账号后，关闭桌面服务也能执行 `bjut mail inbox --desktop`。[账号选择逻辑](../apps/profile/src/selection.rs)只读打开已有设置，按服务选取账号和版本。学习通使用本机凭据文件中的槽位编号。CLI 从系统凭据库取回对应凭据，在自己的进程中建立 SDK 会话。两个进程各自管理 Cookie。账号切换后，CLI 在输出结果、写入附件或提交邮件前重新核对选择。

仅需手动登录时，用 `cargo build --locked -p bjut-cli --no-default-features` 构建。此时 CLI 的依赖中不含 `bjut-profile` 和 SQLite。两个 SDK 可始终独立构建。

## 连接、换号和写入

1. **先选择连接。** [传输层](../crates/bjut-sdk/src/transport/campus.rs)按服务探测物理接口与 DNS。MY 和 CAS 使用同一条可用线路。默认只走直连。采用 `Auto` 且直连失败时，才向宿主请求已经验证的 WebVPN 会话。校园网和宿舍网认证始终使用独立直连，避免认证依赖网关。
2. **在当前会话内请求。** 服务登录建立独立 Cookie。桌面仅共享线路探测结果和网络变化信号。切网后让旧会话失效，换号时撤销旧账号操作，丢弃迟到的响应。调用方应按 [SDK 错误类型](../crates/bjut-sdk/src/error.rs)区分未登录、网络变化、权限不足和上游数据格式变化。
3. **在应用中确认操作结果。** [发信回执](../apps/grade-archive/backend/src/campus/outgoing/receipt.rs)保存在本机，收件人备注按账号读取。发信、变更套餐和下线设备均须由调用方明确发起。若连接中断导致结果未知，先读取远端状态再决定后续操作。普通附件通过 [Mailbox](../crates/bjut-sdk/src/my/mail/mod.rs) 读取，选定邮箱、邮件和附件后才请求文件。桌面端使用受保护的 `POST /api/mail/attachment`，CLI 将结果写到用户指定的新文件。

## 学习通下载

[学习通库](../crates/chaoxing-sdk/src)返回课程和目录对象。分页扫描通过 `ScanSink` 交付结果，下载流提供文件信息、数据块和结束状态。保存前需校验文件名和路径，完整读到流结尾才能确认成功。桌面端的[下载任务](../apps/grade-archive/backend/src/learning)管理本地学期、目录映射、并发、暂停、取消、临时文件和任务进度。切换学习通账号后，旧课程和文件对象不能交给新会话继续请求。

## GitHub 与本机网络工具

[GitHub 客户端](../apps/grade-archive/backend/src/github/client.rs)在令牌模式下使用 Octocrab，按请求保留 HTTP 状态码、响应上限和超时，禁用自动重试与重定向。已登录 GitHub CLI 的用户可继续使用 `gh api`。身份关联、加星、反馈和许愿由桌面应用处理。[更新模块](../apps/grade-archive/backend/src/updates)单独处理下载、签名校验、安装和版本回退。

Node.js 网络工具和 Rust 客户端共用[合成网络样本](../crates/bjut-sdk/tests/fixtures/network.json)。[Node.js 对照测试](../tools/network-contract.test.mjs)用于发现网络环境判断和门户解析的差异。两者可分开构建，独立工具运行时无需 Rust。请只开启一个自动联网任务，避免两个进程同时提交认证。

## 验证方法

在仓库根目录执行。首次安装 Rust 依赖需要访问注册表。依赖已缓存时可给 Cargo 和独立检查脚本增加 `--offline`。

| 命令 | 检查内容 |
| --- | --- |
| `cargo test --locked --workspace` | 两个 SDK、共享账号模块、桌面后端、CLI 和集成测试 |
| `cargo test --locked -p bjut-sdk --no-default-features` | 仅直连的默认配置 |
| `pnpm sdk:test` | 直连与 WebVPN、独立 CLI 与桌面账号、会话边界和下载流 |
| `python3 -B tools/check_sdks.py` | 每次只复制一个库到工作区以外，编译 README 代码和独立示例，在空的运行目录下使用合成响应，并检查生产依赖 |
| `pnpm check` | 额外运行桌面、脚本和网络测试，构建受保护网页，验证 HTTP 兼容性和数据库重开 |
| `pnpm test:release` | 在临时仓库中核对版本、公开源码和发布工具的行为 |

[兼容性测试](../apps/grade-archive/tests/compatibility.mjs)对比旧实现的响应，同时核对本机路径、HTTP 方法以及请求来源和 CSRF 保护。用旧版服务程序交替打开合成数据库的方法见[开发与测试](../apps/grade-archive/README.md#开发与测试)。每次构建都把 Octocrab 等组件的许可文本写入受保护网页的 `THIRD-PARTY.txt`。此外还要在 macOS Apple 芯片和 Windows x64 上分别检查凭据、原生打包、安装、升级和回退。浏览器测试与系统测试的分工见[原生构建工作流](../.github/workflows/native-release.yml)。
