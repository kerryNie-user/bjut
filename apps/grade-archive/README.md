# BJUT 本地服务

教务、学习通、MY 邮箱和网络请求由 `backend` 中的 Rust 服务处理。`src/client` 提供网页。`tests/reference` 仅用于迁移对照测试，生产进程直接运行 `bjut-server`。

## 软件更新

本机服务每天从 GitHub Releases 读取签名清单，按操作系统和处理器架构选择安装包。下载完成后先验证大小和 SHA-256，再替换旧包。点击“安装更新”时，服务会再次验证签名和文件，并检查教务同步、联网和学习通任务是否结束。安装包与状态保存在数据目录的 `updates` 子目录。

发布时使用 `node scripts/sign-release.mjs <安装包路径...>` 生成 `BJUT-release.json` 和各包的校验文件。签名密钥保存在发布机上，由 `BJUT_RELEASE_KEY` 指定文件路径。密钥须与 `backend/src/updates/public.pem` 匹配。将同一版本的清单和安装包一起上传到对应的正式版本。

## 开发与测试

在仓库根目录执行 `pnpm install`，然后进入 `apps/grade-archive`。本目录的命令需要 Node.js 24 或更高版本、pnpm 和稳定版 Rust。

```bash
pnpm dev
```

Vite 网页位于 [127.0.0.1:4318](http://127.0.0.1:4318/)，将 API 请求转给 [本机后端](http://127.0.0.1:4319/)。如果已经安装登录启动项，可以单独执行 `pnpm dev:client` 连接现有服务。该模式会读写实际账号的数据。

若需要隔离测试，可执行 `pnpm test:e2e`。测试会在 4320 端口启动临时数据库，关闭后台任务，并用测试数据模拟账号操作。设置 `PLAYWRIGHT_CHANNEL=chrome` 可以使用本机 Chrome。

```bash
pnpm check
cargo clippy --locked --manifest-path backend/Cargo.toml --all-targets -- -D warnings
pnpm test:e2e
```

`pnpm check` 会运行接口对照测试，在同一套测试数据上比较 Rust 与旧版的返回结果。仅检查 Rust 后端时可执行 `pnpm test:rust`。需要真实网络或系统钥匙串的测试单独标记，默认跳过。

## 构建与安装

```bash
pnpm build
pnpm install-agent
```

手动运行已构建的版本可使用 `pnpm start`。发布包由仓库根目录的 `pnpm release:mac`、`pnpm release:windows` 和 `pnpm release:ubuntu` 分别生成，输出到 `outputs/release`。构建机需要本平台的工具链。Windows 使用 Inno Setup 6，Ubuntu 使用 `dpkg-deb`、`libssl-dev` 与 `pkg-config`。

- macOS 的启动项直接运行 `~/Library/Application Support/GradeArchive/app/bjut-server`。安装器会检查旧服务的任务状态，升级失败时尝试恢复旧版程序。
- Windows 安装包将应用置于 `Program Files\BJUT`，登录后在后台运行。源码安装仍使用用户目录中的启动脚本，需保留构建目录。发布包可从系统“已安装的应用”中卸载。
- Ubuntu 的 `bjut.service` 是用户服务，`bjut-http.socket` 仅监听回环地址的 80 端口并将请求转给 4319 端口。使用 `systemctl --user status bjut.service` 检查服务，`journalctl --user -u bjut.service` 查看日志。通过 `sudo apt remove bjut` 卸载。

安装后从 [bjut.com](http://bjut.com/) 进入。单独修复域名组件可用 `pnpm install-domain`。源码安装可用 `pnpm uninstall-agent` 卸载启动项和域名组件。个人数据与安装文件分开存放。

## 本地数据

| 内容 | 位置 |
| --- | --- |
| macOS 数据目录 | `~/Library/Application Support/GradeArchive/` |
| Windows 数据目录 | `%LOCALAPPDATA%\GradeArchive\` |
| Linux 数据目录 | `$XDG_DATA_HOME/GradeArchive/`，默认使用 `~/.local/share/GradeArchive/` |
| 成绩、课表、考试和设置 | 数据目录中的 `grades.sqlite` |
| macOS 运行日志和错误日志 | 数据目录中的 `server.log` 和 `server-error.log` |
| macOS 教务密码 | 钥匙串项目 `cn.local.grade-archive` |
| Windows 教务密码 | 数据目录中的 `credentials.json`，用当前用户的 DPAPI 加密 |
| Ubuntu 教务密码 | 通过 Secret Service 保存到桌面密钥环 |

在「成绩明细 → 测试成绩」中，已出分课程预填原成绩，也可以按学期添加课程和学分。修改分数后，页面会显示新的累计加权平均分和变化值。留空的课程不计入总分和学分，填 0 分则计入学分。测试记录单独保存在本机，重置分数会恢复原成绩并清空新增课程的测试分。

展开未读邮件并成功读取正文后，应用会向 MY 邮箱写入已读状态。同步失败时可在正文上方重试。

真实教务同步需要先在设置页保存账号密码。解析器已按北工大当前正方登录页和标准成绩接口实现。学校页面字段变化时，同步会明确失败并保留已有历史数据。

## 学习通资料下载

在「设置 → 学习通账号」保存手机号和学习通密码，再打开侧栏「学习通资料」选择课程下载。

在「在学课程」中批量查询或下载，也可以在「全部课程」中搜索并展开单门课程。勾选「资料」「作业」「章节」中的任意几项，点击「查询」更新目录。展开课程后，可以勾选整个文件夹或单个文件，点击「下载所选」。并发数和下载范围按账号保存，浏览器会记住搜索词、已展开的文件夹和勾选的文件。

默认同时查询本次选中的所有课程。要限制并发数，可在「设置 → 学习通账号」中选择每次最多查询的门数。扫描完成后逐个下载文件。右上角可暂停、继续或取消任务。服务重启后需要重新发起任务，已下载且校验通过的文件会自动跳过。

默认下载目录为 `Desktop/BJUT/课程名称`。资料保留原目录结构，作业按名称分目录保存题目文本、题图和允许下载的附件。限时或未开放的作业会标为不可下载。章节插图和允许下载的附件直接保存在对应章节下。目录会略过空文件夹，分页内容按原顺序合并。点击「查看正文」可展开阅读，点击「保存为文本」可将文字另存到浏览器的下载目录。正文不计入待下载文件。视频和互动任务仍需在学习通中完成。同名文件另存，已有文件保留。

账号密码在首次登录成功后保存到用户数据目录的 `learning/credentials.json`。macOS/Linux 文件权限为 0600、目录权限为 0700。Windows 使用当前用户数据目录的权限。服务启动时后台自动登录，下载前自动重新认证。凭据文件位于程序安装目录之外，更新不会覆盖。遇到验证码或二次认证会提示，不自动绕过。

## 校园与宿舍网络

「网络」页面与侧栏共享实时状态。连接 `bjut_wifi` 时使用 `wlgn.bjut.edu.cn`。连接 `bjut-sushe-*` 时使用 `http://10.21.221.98/a79.htm`。后台监听网络变化，使用已保存的账号密码按需认证。宿舍账号后缀从门户配置读取，当前为 `@campus`。

“校园认证已通过”和“宿舍认证已通过”均来自对应门户的会话核验。普通热点外网可用只显示“已联网”。自动认证不切换到其他 Wi-Fi，用户点击“立即联网”仍可显式发起连接。认证检查、结果和错误会通过 SSE 同步到页面，无需手动刷新。
