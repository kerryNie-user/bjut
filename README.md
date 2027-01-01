# BJUT · 北京工业大学校园助手

查课表和考试、试算加权成绩、看专业排名、找空教室、下载学习通资料。BJUT 在你的电脑上运行，支持 Apple 芯片的 Mac 和 Windows x64 电脑。

**[下载最新版本](https://github.com/kerryNie-user/bjut/releases/latest)** · [选择安装包](#下载安装) · [反馈问题](https://github.com/kerryNie-user/bjut/issues)

![成绩总览。柱形表示单学期加权，折线分别表示累计加权和专业排名，名次越靠前位置越高](docs/screenshots/overview.png)

*非官方项目，界面截图均使用模拟数据。*

**[专有软件许可 · Proprietary license](LICENSE)**　仅授权个人非商业使用。未经权利人事先书面授权，禁止用 AI 复制、改写或再分发受保护的内容。适用范围及例外见协议。[网络工具](packages/network/LICENSE)继续使用 MIT 许可。

Personal, noncommercial use only. AI-assisted copying, rewriting and redistribution require prior written permission. See the license for scope and exceptions.

## 把一门课的成绩从 90 改成 95，累计加权会变多少？

打开「成绩明细 → 测试成绩」，可以修改已有课程的测试分，也可以添加还没出分的课程。示例里有 20 门课，每门 3 学分，成绩都是 90 分。只把「课程1」的测试分改成 95，累计加权就从 **90.00** 变成 **90.25**。

测试分留空时，这门课的分数和学分都不参与计算。填 0 分则计入学分。试算记录单独保存在本机，真实成绩保持原样。

<details>
<summary>查看测试成绩界面</summary>

![课程1的测试分改为 95，其余课程保持 90 分，累计加权增加 0.25](docs/screenshots/trial.png)

</details>

## 从选课到出分

- **查已选课程和教学班。** 在「课表 → 选课」查看已选课表，按课程类别、星期和关键词查班。系统标出已选和冲突课程，选课和退课请在教务系统办理。
- **找空教室。** 选好校区、教学楼和起止节次，可跨天查找空教室。选定一间教室也能查看整周的占用情况。
- **查课表和考试。** 总览按时间列出当天的课和考试。周课表里可以查看考试，点「考试安排」查看教务考试和学习通测验。课表可导出为整学期的白底黑字图片。
- **查作业和下载学习通资料。** 可切换本学期和全部课程，按提交状态筛选作业。每门课的文件分存到「资料」「作业」「章节」。课程名和子目录名可在本机修改，旧文件默认留在原处。
- **看成绩和专业排名。** 在培养方案中查看各类课程的学分完成情况。同图比较学期加权、累计加权和专业排名。排名包含通识课，开学时公布的名次显示在上一学期。
- **收发 MY 邮件。** 在「会话」里先选联系人，再按主题查看往来邮件。点击气泡下方的「回复」可以回复指定来信，联系人备注只保存在本机。切回「邮件」可以写信、全部回复、转发正文，也能添加附件、抄送和密送。
- **连校园网。** 在教学区和宿舍之间切换时按需认证，可查看流量与余额、更改套餐或断开在线设备。在校外可以通过「网络」页登录学校 WebVPN。

在「设置 → 首页显示」分别打开或关闭成绩总览、今日安排和近期考试。关掉浏览器再打开，先看到上次成功同步的结果。后台刷新成功后再替换，教务系统暂时连不上时也能看课表和成绩。

<details>
<summary>查看一周课表</summary>

![按周排列的课程，左侧合并显示连续两节的起止时间，课程卡片显示教室和教师](docs/screenshots/timetable.png)

</details>

<details>
<summary>查看学习通的章节正文和附件选择</summary>

![展开章节正文，勾选一份练习，单独下载所选附件](docs/screenshots/learning.png)

</details>

## 下载安装

下表可直接下载 [v0.11.0](https://github.com/kerryNie-user/bjut/releases/tag/v0.11.0) 安装包。日常使用无需安装 Rust、Node.js 或其他开发工具。

| 系统 | 安装包 |
| --- | --- |
| macOS 13.5 及以上 | [Apple 芯片](https://github.com/kerryNie-user/bjut/releases/download/v0.11.0/BJUT-0.11.0-macOS-arm64.dmg) |
| Windows 10 / 11 | [Intel 或 AMD 64 位](https://github.com/kerryNie-user/bjut/releases/download/v0.11.0/BJUT-0.11.0-Windows-x64.exe) |

Mac 用户打开 DMG 后运行「安装 BJUT」。Windows 用户运行 EXE。

1. 安装器会配置登录自启动，并尝试将这台电脑上的 `bjut.com` 指向本机。首次打开 BJUT 时，按引导填写教务管理系统的用户名和密码，也可以点「体验示例」，先用模拟数据试用。
2. 要下载学习通资料，在「设置」中展开「账号与密码」，单独登录学习通。第一次查询时，先选课程，再勾选需要的内容。
3. 在这台电脑上可用 `http://bjut.com/` 进入。如果域名配置失败、80 端口已占用或浏览器强制跳转到 HTTPS，请用本机地址 `http://127.0.0.1:4319/`。

## 账号与更新

成绩、课表和设置保存在本机。教务系统、MY 门户、校园网和学习通分别保存账号和密码。macOS 使用钥匙串，Windows 使用 DPAPI。

**从 v0.6.0 或更早版本升级时**，BJUT 会把原来保存的教务账号和密码各复制一份给 MY 和校园网。已单独配置的账号会保留。三处以后可以分别修改，移除后也不会自动补回。如果你的密码本来就不同，请在「设置」中更新对应的一项。

在「设置」中展开「账号与密码」，可以分别修改教务管理系统、MY 门户、校园网和学习通的登录信息。MY 门户或校园网尚未配置时，点左侧图标可复制已保存的教务账号和密码。已经配置过的账号，也可以点对应图标并确认移除。

从旧版升级后，BJUT 首次读取学习通账号和密码时会尝试迁移，写入系统存储并读回核对后才会替换原文件。**如果迁移失败，`learning/credentials.json` 仍包含明文账号和密码。** 请在「设置 → 账号与密码 → 学习通」里重试。反馈问题时请勿上传数据目录、账号或含个人信息的截图。

同步时应用会连接学校和学习通的服务。后台在设定的同步时间通过 [GitHub Releases](https://github.com/kerryNie-user/bjut/releases) 检查更新，自动下载并校验适合本机的安装包。你可以在「设置 → 软件更新」里单独检查或下载，默认需要点击「安装更新」才会安装并重启服务。也可以打开「自动安装更新」。

在「设置 → 软件更新 → 更新简介与回退」查看各版变化。要使用旧版，先下载对应版本，再点「回退」并确认。回退前会备份本机数据库，关闭自动安装更新。回退到 0.6.0 或更早的版本后，教务、MY 和校园网共用一套账号。

在「设置」里可选择连接 GitHub。「我要许愿」会向本仓库提交公开 Issue，发送失败的内容会留在本机重试。请勿填写个人信息。「为作者点赞」会用你连接的 GitHub 账号给仓库加星。

## 校园网与校外访问

Mac 和 Windows 客户端会优先通过物理网卡访问校内服务，使用该网卡的 IPv4 地址和 DNS 服务器。教学区和宿舍认证只通过当前 Wi-Fi 进行。教务查询、MY 门户、校园邮箱和网络自助服务可以使用有线网络或 Wi-Fi。

在「网络」页登录学校 WebVPN，开启「校外自动使用 WebVPN」。客户端分别检查各项校内服务，只有直连不可用的服务才会尝试已登录的 WebVPN。客户端不会因请求超时而换一条线路重复提交。学习通、GitHub 和软件更新仍使用原来的网络设置。

客户端不会修改系统代理、路由表或切换 TUN。若 VPN 强制接管流量或禁止局域网访问，直连仍可能受限。

## 使用 Rust SDK 和命令行

[教务、MY 邮箱和校园网络](crates/bjut-sdk/README.md)与[学习通](crates/chaoxing-sdk/README.md)可以分别作为 Rust 路径依赖使用。[命令行客户端](apps/cli/README.md)直接调用这两个库。使用它们只需 Rust 构建环境，无需安装桌面应用、启动网页服务或创建 BJUT 数据库。

在仓库根目录执行以下命令。前两条以合成响应运行示例，第三条列出命令行选项。终端查询优先使用桌面端已选择的对应服务账号。用 `bjut account --service my --json` 可以离线检查是否配置了 MY 账号。需要临时使用其他账号时加 `--manual`。

```bash
cargo run --locked -p bjut-sdk --example grades --features test-support
cargo run --locked -p chaoxing-sdk --example courses --features test-support
cargo run --locked -p bjut-cli -- --help
```

[模块职责与验证方法](docs/sdk-architecture.md)说明如何在仓库外运行示例，以及桌面服务如何处理缓存、下载和账号切换。

## 从源码运行

[设计规范与测试入口](docs/README.md)按功能列出界面、账号、同步、网络和安装约定。首次连接教务或选择「稍后设置」后，可跟着示例设置账号、使用 WebVPN、切换邮箱视图、查找和下载学习通资料、提交意见反馈。随时点「跳过」，以后可在「设置」页标题旁点「重看使用引导」。只想预览时，用本机服务打开 `/example/?guide=1`。

开发环境需要稳定版 Rust（支持 2024 版）、Node.js 24 及以上和 pnpm。克隆仓库后，在根目录执行以下命令。

```bash
pnpm install
pnpm grades:dev
```

网页使用本机 4318 端口，Rust 服务使用 4319 端口。已经安装 BJUT 的电脑请先读[开发与测试说明](apps/grade-archive/README.md#开发与测试)，避免和现有服务共用端口或误写个人数据。

[React 界面](apps/grade-archive/src/client) · [Rust 后端](apps/grade-archive/backend) · [系统适配](apps/grade-archive/backend/src/platform) · [安装与打包](apps/grade-archive/README.md#构建与安装) · [本地数据位置](apps/grade-archive/README.md#本地数据)

<details>
<summary>测试、打包与源码安装命令</summary>

提交到 `main` 或向它发起合并请求后，[GitHub Actions](https://github.com/kerryNie-user/bjut/actions/workflows/native-release.yml) 会自动测试和打包。在这个页面选择「Run workflow」可以单独构建。维护者在 Mac 上可双击 `tools/发布.command` 发布新版，详见[发布步骤](apps/grade-archive/README.md#发布步骤)。

| 命令 | 用途 |
| --- | --- |
| `pnpm sdk:test` | 测试教务及网络直连、可选 WebVPN、学习通和 CLI |
| `pnpm sdk:verify` | 在仓库外分别构建两个示例，检查生产依赖和 README 中的 Rust 代码 |
| `pnpm check` | 检查类型，运行 Rust、前端、接口兼容性和网络测试，构建生产版本 |
| `pnpm --dir apps/grade-archive test:e2e` | 使用 Playwright 在隔离环境测试各页面 |
| [发布流程](apps/grade-archive/README.md#发布步骤) | 区分本机预览、公开构建与正式发布，核对签名和回退条件 |
| `pnpm release:verify 运行编号` | 下载并核对当前提交对应的两个构建包 |
| `pnpm release:mac` | 用 Xcode Command Line Tools 为 Apple 芯片 Mac 构建 DMG |
| `pnpm release:private` | 在装有 7-Zip 的 Mac 上核验已签名的发布清单，将 Mac 和 Windows 的安装包分别加密到 `outputs/private`，每个包使用独立口令 |
| `pnpm release:mac:private` | 在 `outputs/private` 生成加密 DMG，独立口令保存在 `~/Library/Application Support/BJUT Build Keys/`，请分开保管和传递 |
| `pnpm release:windows` | 用 Inno Setup 6 构建 Windows x64 安装包 |
| `pnpm --dir apps/grade-archive build` 与 `pnpm agents:install` | 依次执行，构建应用并注册登录启动项 |
| `pnpm --dir apps/grade-archive uninstall-agent` | 卸载源码安装的启动项和域名组件，保留个人数据 |

[网络工具](packages/network)可通过 `pnpm network:login` 和 `pnpm network:web` 单独运行。[旧版对照测试](apps/grade-archive/tests/reference)用于核对迁移前后的接口和数据库行为。

</details>
