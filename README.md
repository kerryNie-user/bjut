# BJUT

BJUT 在自己的电脑上运行，浏览器通过本机地址访问成绩、课表、考试、学习通、MY 邮箱和校园网。React 提供页面，Rust 服务负责同步、查询、下载和网络状态推送。升级会继续使用已有的 SQLite 数据库、已保存的账号和个人设置。

## 安装

从 [下载页](https://github.com/kerryNie-user/bjut/releases/latest) 选择与本机架构相符的安装包。安装包内含 Rust 服务和网页，日常使用无需安装开发工具。

| 系统 | 安装包 | 使用方法 |
| --- | --- | --- |
| macOS 13.5 及以上 | Apple 芯片选 `macOS-arm64.dmg`，Intel 芯片选 `macOS-x64.dmg` | 打开磁盘映像，运行“安装 BJUT” |
| Windows 10 或 11 | `Windows-x64.exe` | 运行安装程序，按提示授权 |
| Ubuntu 24.04 桌面版 | Intel 或 AMD 选 `Ubuntu-amd64.deb`，ARM 选 `Ubuntu-arm64.deb` | 打开软件安装程序，或在下载目录运行 `sudo apt install ./文件名.deb` |

安装器配置登录启动和本机地址。首次打开 [bjut.com](http://bjut.com/) 时，按引导填写教务账号和密码。学习通账号在“设置”里单独添加。若 80 端口已被其他应用占用，或浏览器强制跳转到 HTTPS，请使用[本机备用入口](http://127.0.0.1:4319/)。

macOS 使用登录启动项和钥匙串，Wi-Fi 名称读取工具在后台运行。Windows 使用注册表登录启动项和当前用户的 DPAPI。Ubuntu 使用 systemd 用户服务、桌面密钥环和 NetworkManager，需在图形桌面会话中使用。域名指向本机回环地址，修改域名时系统可能会要求管理员授权。

## 软件更新

后台每天检查一次 [GitHub Releases](https://github.com/kerryNie-user/bjut/releases)，发现适用于本机的新版后会下载并校验安装包。在“设置 → 软件更新”中可以单独检查或下载。点击“安装更新”才会启动安装器，安装期间服务会重启。已经下载的版本可离线安装。

## 从源码运行

准备支持 2024 版的稳定版 Rust 工具链、Node.js 24 或更高版本以及 pnpm。macOS 构建安装包还需要 Xcode Command Line Tools。

```bash
pnpm install
pnpm grades:dev
```

开发网页使用 [4318 端口](http://127.0.0.1:4318/)，服务默认监听本机 4319 端口。如果本机已安装 BJUT，请参阅[开发与测试说明](apps/grade-archive/README.md)，避免开发服务与登录启动项共用端口和数据库。

在仓库根目录执行以下命令，可在当前系统上构建并注册登录启动项。

```bash
pnpm --dir apps/grade-archive build
pnpm agents:install
```

| 命令 | 用途 |
| --- | --- |
| `pnpm check` | 检查类型，运行 Rust、前端、接口兼容性和网络测试，构建生产版本 |
| `pnpm --dir apps/grade-archive test:e2e` | 用 Playwright 测试首次使用和各页面的操作 |
| `pnpm release:mac` | 为当前 Mac 架构生成 DMG 和 SHA-256 校验文件，输出到 `outputs/release` |
| `pnpm release:windows` | 使用 Inno Setup 6 构建 Windows x64 安装包 |
| `pnpm release:ubuntu` | 在 Ubuntu 24.04 上为当前架构生成 DEB 安装包 |
| `pnpm --dir apps/grade-archive uninstall-agent` | 卸载本机启动项和域名组件，保留个人数据 |

## 代码位置

- [后端](apps/grade-archive/backend)使用 Axum、Tokio 和 SQLite。教务、学习通、邮箱与网络逻辑按模块维护。
- [网页](apps/grade-archive/src/client)包含 React 界面和浏览器缓存。
- [系统适配](apps/grade-archive/backend/src/platform)分别实现 macOS、Windows 和 Linux 的凭据、网络、文件选择与安装流程。[安装脚本](apps/grade-archive/scripts)按系统分目录维护。
- [网络工具](packages/network)包含 macOS 监听器、Wi-Fi 授权工具和独立命令行。`pnpm network:login` 和 `pnpm network:web` 可以单独使用。正常安装后由 Rust 服务管理自动登录。
- [旧版对照测试](apps/grade-archive/tests/reference)保留迁移前的实现，用于校验接口和数据库行为。安装包只包含生产运行所需文件。
