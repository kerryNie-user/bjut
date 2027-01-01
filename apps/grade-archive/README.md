# BJUT 本地服务

`src/client` 提供网页，`backend` 中的 `bjut-server` 提供本机 HTTP API。后端通过 [bjut-sdk](../../crates/bjut-sdk/README.md) 访问教务、MY 邮箱和校园网络，通过 [chaoxing-sdk](../../crates/chaoxing-sdk/README.md) 访问学习通。同步计划、数据库、账号凭据、消息通知和文件下载队列由后端管理。`tests/reference` 仅用于迁移对照测试。

[设计规范](../../docs/README.md) · [SDK 与 CLI 的独立验证](../../docs/sdk-architecture.md)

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

Rust 工作区统一使用根目录的 `Cargo.toml` 和 `Cargo.lock`。直接执行 Cargo 命令时，默认产物位于仓库根目录的 `target`。受保护的桌面构建仍使用 `backend/target`，网页和服务程序必须来自同一次构建。

如需与已知的旧版本交替启动，先执行 `pnpm build`，再执行 `node tests/reopen.mjs /path/to/trusted/bjut-server`，将参数替换为可信旧版服务程序的绝对路径。该测试在临时目录中创建合成数据，依次比较表内容与本机接口响应，还会核对输入错误、临时跳转、缓存头和事件流的首次推送。省略参数时，测试使用当前版本完成重启检查。

## 构建与安装

```bash
pnpm build
pnpm install-agent
```

手动运行已构建的版本可使用 `pnpm start`。发布包由仓库根目录的 `pnpm release:mac` 和 `pnpm release:windows` 分别生成，输出到 `outputs/release`。构建机需要本平台的工具链。Windows 使用 Inno Setup 6。

- macOS 的启动项直接运行 `~/Library/Application Support/GradeArchive/app/bjut-server`。安装器会检查旧服务的任务状态，升级失败时尝试恢复旧版程序。
- Windows 安装包将应用置于 `Program Files\BJUT`，登录后在后台运行。源码安装仍使用用户目录中的启动脚本，需保留构建目录。发布包可从系统“已安装的应用”中卸载。

安装后从 [bjut.com](http://bjut.com/) 进入。单独修复域名组件可用 `pnpm install-domain`。源码安装可用 `pnpm uninstall-agent` 卸载启动项和域名组件。个人数据与安装文件分开存放。

## 体验示例和常用功能

在首次连接页点「体验示例」，或在本机地址后加 `/example/`。示例使用虚构数据，刷新后重置。访问 `/example/?guide=1` 可以预览首次使用引导。在设置页标题旁点「重看使用引导」，关闭后仍停留在设置页。

| 页面 | 使用方法 |
| --- | --- |
| 总览 | 在「设置 → 首页显示」分别开关成绩、今日安排和近期考试。全部关闭后，首页仍保留设置入口 |
| 成绩明细 | 「测试成绩」按学期试填分数和学分，真实成绩不变。「培养方案」沿用教务认定，学分已够但未通过时显示「待教务认定」 |
| 课表 | 点击课程复制当天的时间和地点，图片按钮导出整学期课表。选课视图可按星期、课名或课程号查班，选课和退课在教务系统办理 |
| 考试安排 | 将重复的学习通测验关联到教务场次，首页随即去重。到考试页撤销后可恢复显示 |
| 邮箱 | 「邮件」支持写信、回复、全部回复与转发，转发时重新添加附件。「会话」按联系人和主题查看，点气泡下方的「回复」选择原信 |
| 学习通资料 | 作业清单可筛选截止时间和提交状态。估算时间标「约」，信息不足时保留未知状态 |

回复窗口把正文与历史分开。收起引用只改变预览，关闭「随信发送」才会从邮件中移除引用。会话底部快捷回复最近一封来信，只发送新正文。**离开邮箱或刷新前，请另存未发出的草稿。** 详情见[会话交互](../../docs/interface.md#邮件会话)和[邮件数据规则](../../docs/data.md#邮件)。

## 本地数据

| 内容 | 位置 |
| --- | --- |
| macOS 数据目录 | `~/Library/Application Support/GradeArchive/` |
| Windows 数据目录 | `%LOCALAPPDATA%\GradeArchive\` |
| 成绩、课表、已选课程与查班记录、考试和设置 | 数据目录中的 `grades.sqlite` |
| macOS 运行日志和错误日志 | 数据目录中的 `server.log` 和 `server-error.log` |
| macOS 教务密码 | 钥匙串项目 `cn.local.grade-archive` |
| Windows 教务密码 | 数据目录中的 `credentials.json`，用当前用户的 DPAPI 加密 |
| MY 和校园网密码 | macOS 钥匙串分别使用 `cn.local.grade-archive.my` 和 `cn.local.grade-archive.network`。Windows 用 DPAPI 加密，分别保存到 `my-protected.json` 和 `network-protected.json` |
| 学习通密码 | macOS 钥匙串使用 `cn.local.grade-archive.chaoxing`。Windows 加密文件为 `learning-protected.json` |

从共用教务凭据的旧版升级时，服务仅在 MY 或校园网账号从未单独配置、也未主动移除时复制一次凭据。钥匙串锁定时，解锁后重启服务重试。密码不同时请在「设置 → 账号与密码」分别修改。

首次读取旧版 `learning/credentials.json` 时，服务先写入系统存储并读回比对，成功后原文件只保留随机标识。**迁移失败会保留含明文凭据的旧文件。** 请在学习通账号设置中重试，避免把旧文件放进日志或备份包。换回 v0.4.0 时需重新登录学习通。

## 学习通资料下载

展开「设置 → 账号与密码」配置学习通。在「在学课程」中批量查询，或从「全部课程」选择一门。勾选资料、作业或章节后点「查询」，再勾选文件夹或文件并点「下载所选」。可在顶部暂停、继续或取消任务。并发上限在学习通账号设置中调整，见[任务规则](../../docs/data.md#学习通)。

默认下载到 `Desktop/BJUT/课程名称`，保留原有目录和同名文件。作业和章节只保存允许下载的内容。用「查看正文」阅读或用「保存为文本」另存正文。视频、互动任务和未开放作业需在学习通内处理。

## 校园与宿舍网络

「暂停自动联网」同时作用于校园网和宿舍网，关闭浏览器后仍有效。暂停时可点「立即联网」。在「已登录设备」中查看完整地址，流量提醒在设置中单独开启。门户核验、自动重试和独立工具的运行方式见[网络与认证](../../docs/network.md)。

## 软件更新

本机服务每天从 GitHub Releases 读取签名清单，按操作系统和处理器架构选择安装包。下载完成后先验证大小和 SHA-256，再替换旧包。点击“安装更新”时，服务会再次验证签名和文件，并检查教务同步、联网和学习通任务是否结束。安装包与状态保存在数据目录的 `updates` 子目录。

在「设置 → 软件更新 → 更新简介与回退」可查看随应用保存的版本说明。回退时只下载列表中的正式版本。安装前会复核该版签名清单和安装包，备份数据库到 `updates/backups`，并关闭自动安装更新。旧版和新版的安装包分开保存。回退到 0.6.0 或更早版本时，MY 和校园网会使用教务账号。

## 发布包保护

[中英文专有许可](../../LICENSE)适用于本项目的原创部分。运行 `pnpm build` 时，Vite 先在 `backend/target/ui-input` 生成网页，构建脚本再将脚本和样式加密到 `dist/ui.bjut`。每次构建都会生成新密钥。请将同一次构建的服务程序和 `dist` 一起安装或回滚。可以在应用目录执行 `backend/target/release/bjut-server --verify-ui dist` 检查配对和完整性。

服务启动时验证资源包、首页和许可文本，只从内存提供校验过的页面。开发时使用 `pnpm dev`。发布版使用全程序链接优化并剥离符号。离线服务包含解密所需的材料，浏览器也能读取运行中的脚本。请勿把账号、口令或发布签名私钥写入前端。

公开安装包可直接安装，升级时由客户端验证签名清单。需要用口令单独保管安装包时，将两个原包和签名清单放在仓库的 `outputs/release` 目录，在装有 7-Zip 的 Mac 上运行 `pnpm release:private`。脚本逐个核对签名清单中的摘要，再加密生成两个 7z 文件，验证解压结果后写入 `outputs/private` 下的独立目录。各包口令存放在 `~/Library/Application Support/BJUT Build Keys/` 下与该目录同名的文本文件里。请分开保管。

## 发布步骤

在独立的公开工作区操作。仓库根目录的 [发布工具](../../tools/publish.py)按暂存区选择改动。先核对分支和 `git diff --cached`，只选入已审查的文件。公开版保留已选课表和查课。发布机需要 Git、Python 3.9 以上、Node.js 24 以上、pnpm 和有仓库写权限的 GitHub CLI。签名私钥只留在发布机，默认位置为 `~/.config/bjut-release/signing.pem`，也可设置 `BJUT_RELEASE_KEY` 指定路径。

| 目的 | 仓库根目录命令 | 结果 |
| --- | --- | --- |
| 预览 | `pnpm release:plan 版本号 --summary "更新简介"` | 离线检查文件范围和版本变更 |
| 公开构建 | `pnpm release:build 版本号 --summary "更新简介"` | 提交并推送构建分支，触发[双平台工作流](../../.github/workflows/native-release.yml) |
| 验证构建 | `pnpm release:verify 运行编号` | 按当前提交核对任务来源、文件名、摘要和安装包内容 |
| 正式发布 | `pnpm release:publish 版本号 --summary "更新简介"` | 等待构建通过，在本机签名并核对草稿，推送主分支和标签，再发布版本 |

Mac 也可双击 [发布.command](../../tools/发布.command)。预览后直接回车退出，输入 `build` 会公开源码，输入带 `v` 的版本号确认发布。正式发布可附加 `--notes 文件路径`。如需逐步核对草稿，见 `pnpm release:ship --help`。

| 平台 | 原生检查 |
| --- | --- |
| macOS，Apple 芯片 | 挂载 DMG、应用签名、钥匙串、WebKit 和 Chromium 邮箱弹窗 |
| Windows x64 | 系统凭据、安装、升级、卸载、Chromium、Firefox 和 WebKit 邮箱弹窗 |

- 远端手动构建只读取已推送的提交。核对 [Native packages](https://github.com/kerryNie-user/bjut/actions/workflows/native-release.yml) 的源码检查和两个平台的任务。网页回归通过后，真实无线网卡、学校账号等条件仍需现场验证。
- 中断后在同一工作区用相同版本号、简介和说明继续。提交不符或同名文件内容不同就停止，检查差异，不强推、不覆盖标签。
- 发布后核对 [Releases](https://github.com/kerryNie-user/bjut/releases) 的两份安装包、两份校验文件与签名清单，并查看[下载验证](../../.github/workflows/verify-downloads.yml)。
