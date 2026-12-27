# BJUT · 北京工业大学校园助手

查课表和考试、试算加权成绩、看专业排名、按章节下载学习通资料。BJUT 在你的电脑上运行，支持 macOS、Windows 和 Ubuntu。

**[下载最新版本](https://github.com/kerryNie-user/bjut/releases/latest)** · [选择安装包](#下载安装) · [反馈问题](https://github.com/kerryNie-user/bjut/issues)

![成绩总览。柱形表示单学期加权，折线分别表示累计加权和专业排名，名次越靠前位置越高](docs/screenshots/overview.png)

*非官方项目，界面截图均使用模拟数据。*

## 把一门课的成绩从 90 改成 95，累计加权会变多少？

打开「成绩明细 → 测试成绩」，可以修改已有课程的测试分，也可以添加还没出分的课程。示例里有 20 门课，每门 3 学分，成绩都是 90 分。只把「课程1」的测试分改成 95，累计加权就从 **90.00** 变成 **90.25**。

测试分留空时，这门课的分数和学分都不参与计算。填 0 分则计入学分。试算记录单独保存在本机，真实成绩保持原样。

<details>
<summary>查看测试成绩界面</summary>

![课程1的测试分改为 95，其余课程保持 90 分，累计加权增加 0.25](docs/screenshots/trial.png)

</details>

## 从选课到出分

- **查课表和考试。** 切换学期和教学周，查看上课教室、考试时间和考场。
- **按需下载学习通资料。** 选择资料、作业或章节，再勾选整个文件夹或单个附件。正文可展开阅读或另存，已下载并校验通过的文件会跳过。
- **看成绩和专业排名。** 同图比较学期加权、累计加权和专业排名。排名包含通识课，开学时公布的名次显示在上一学期。
- **读 MY 邮件。** 正文加载成功后，已读状态会同步回 MY 邮箱。同步失败可在邮件里重试。
- **连校园网。** 在教学区和宿舍之间切换时按需认证，还能查看可用流量、网费余额和套餐。

关掉浏览器再打开，先看到上次成功同步的结果。后台刷新成功后再替换，教务系统暂时连不上时也能看课表和成绩。

<details>
<summary>查看一周课表</summary>

![按周排列的课程，左侧合并显示连续两节的起止时间，课程卡片显示教室和教师](docs/screenshots/timetable.png)

</details>

<details>
<summary>查看学习通的章节正文和附件选择</summary>

![展开章节正文，勾选一个课件，单独下载所选附件](docs/screenshots/learning.png)

</details>

## 下载安装

下表可直接下载 [v0.4.0](https://github.com/kerryNie-user/bjut/releases/tag/v0.4.0) 安装包。日常使用无需安装 Rust、Node.js 或其他开发工具。

| 系统 | 安装包 |
| --- | --- |
| macOS 13.5 及以上 | [Apple 芯片](https://github.com/kerryNie-user/bjut/releases/download/v0.4.0/BJUT-0.4.0-macOS-arm64.dmg) · [Intel 芯片](https://github.com/kerryNie-user/bjut/releases/download/v0.4.0/BJUT-0.4.0-macOS-x64.dmg) |
| Windows 10 / 11 | [Intel 或 AMD 64 位](https://github.com/kerryNie-user/bjut/releases/download/v0.4.0/BJUT-0.4.0-Windows-x64.exe) |
| Ubuntu 24.04 桌面版 | [Intel 或 AMD 64 位](https://github.com/kerryNie-user/bjut/releases/download/v0.4.0/BJUT-0.4.0-Ubuntu-amd64.deb) · [ARM 64 位](https://github.com/kerryNie-user/bjut/releases/download/v0.4.0/BJUT-0.4.0-Ubuntu-arm64.deb) |

Mac 用户打开 DMG 后运行「安装 BJUT」。Windows 用户运行 EXE。Ubuntu 用户用软件安装程序打开 DEB，或在下载目录运行 `sudo apt install ./文件名.deb`。

1. 安装器会配置登录自启动，并尝试将这台电脑上的 `bjut.com` 指向本机。首次打开 BJUT 时，按引导填写学校统一身份认证账号和密码，也可以稍后设置。
2. 要下载学习通资料，在「设置 → 学习通账号」单独登录。第一次查询时，先选课程，再勾选需要的内容。
3. 在这台电脑上可用 `http://bjut.com/` 进入。如果域名配置失败、80 端口已占用或浏览器强制跳转到 HTTPS，请用本机地址 `http://127.0.0.1:4319/`。

## 账号与更新

成绩、课表和设置保存在本机。教务密码由 macOS 钥匙串、Windows DPAPI 或 Ubuntu 桌面密钥环保管。**学习通账号和密码以明文保存在本机数据目录的 `learning/credentials.json` 中。** 请只在自己的电脑上使用，反馈问题时不要上传数据目录、账号或含个人信息的截图。

同步时应用会连接学校和学习通的服务。后台每天通过 [GitHub Releases](https://github.com/kerryNie-user/bjut/releases) 检查更新，自动下载并校验适合本机的安装包。你可以在「设置 → 软件更新」里单独检查或下载，点击「安装更新」才会安装并重启服务。

## 从源码运行

开发环境需要稳定版 Rust（支持 2024 版）、Node.js 24 及以上和 pnpm。克隆仓库后，在根目录执行以下命令。

```bash
pnpm install
pnpm grades:dev
```

网页使用本机 4318 端口，Rust 服务使用 4319 端口。已经安装 BJUT 的电脑请先读[开发与测试说明](apps/grade-archive/README.md#开发与测试)，避免和现有服务共用端口或误写个人数据。

[React 界面](apps/grade-archive/src/client) · [Rust 后端](apps/grade-archive/backend) · [系统适配](apps/grade-archive/backend/src/platform) · [安装与打包](apps/grade-archive/README.md#构建与安装) · [本地数据位置](apps/grade-archive/README.md#本地数据)

<details>
<summary>测试、打包与源码安装命令</summary>

| 命令 | 用途 |
| --- | --- |
| `pnpm check` | 检查类型，运行 Rust、前端、接口兼容性和网络测试，构建生产版本 |
| `pnpm --dir apps/grade-archive test:e2e` | 使用 Playwright 在隔离环境测试各页面 |
| `pnpm release:mac` | 用 Xcode Command Line Tools 为当前 Mac 构建 DMG |
| `pnpm release:windows` | 用 Inno Setup 6 构建 Windows x64 安装包 |
| `pnpm release:ubuntu` | 在 Ubuntu 24.04 上为当前架构构建 DEB |
| `pnpm --dir apps/grade-archive build` 与 `pnpm agents:install` | 依次执行，构建应用并注册登录启动项 |
| `pnpm --dir apps/grade-archive uninstall-agent` | 卸载源码安装的启动项和域名组件，保留个人数据 |

[网络工具](packages/network)可通过 `pnpm network:login` 和 `pnpm network:web` 单独运行。[旧版对照测试](apps/grade-archive/tests/reference)用于核对迁移前后的接口和数据库行为。

</details>
