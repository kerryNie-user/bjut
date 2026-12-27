# BJUT

BJUT 在自己的电脑上运行，浏览器通过本机地址访问成绩、课表、考试、学习通、MY 邮箱和校园网。React 提供页面，Rust 服务负责同步、查询、下载和网络状态推送。升级会继续使用已有的 SQLite 数据库、钥匙串和个人设置。

## 在 Mac 上使用

打开与本机架构匹配的 DMG，运行“安装 BJUT”。安装器配置本地域名、注册登录启动项，然后启动服务并打开 [bjut.com](http://bjut.com/)。需要修改本机域名配置时，macOS 会请求管理员授权。首次使用请按页面引导填写教务账号和密码。学习通账号在“设置”中单独添加。

安装包自带可执行文件和网页资源，使用时无需安装 Node.js 或 Rust。默认域名仅在完成本机配置后使用。如果域名访问失败，可以直接打开 [本机服务](http://127.0.0.1:4319/)。在“设置”中修改域名后，后续升级会沿用该域名。

macOS 登录后由 `cn.local.grade-archive` 启动 `bjut-server`。网络变化由原生监听器报告，Wi-Fi 名称读取工具以后台应用运行。只有主动在网络页面申请读取权限时才会打开授权窗口。

## 软件更新

后台每天检查一次 [GitHub Releases](https://github.com/kerryNie-user/bjut/releases)，发现适用于本机的新版后会下载并校验安装包。在“设置 → 软件更新”中可以单独检查或下载。点击“安装更新”才会启动安装器，安装期间服务会重启。已经下载的版本可离线安装。

## 从源码运行

准备支持 2024 版的稳定版 Rust 工具链、Node.js 24 或更高版本以及 pnpm。macOS 构建安装包还需要 Xcode Command Line Tools。

```bash
pnpm install
pnpm grades:dev
```

开发网页使用 [4318 端口](http://127.0.0.1:4318/)，服务默认监听本机 4319 端口。如果本机已安装 BJUT，请参阅[开发与测试说明](apps/grade-archive/README.md)，避免开发服务与登录启动项共用端口和数据库。

在 macOS 上从源码构建并安装登录启动项，可在仓库根目录执行以下命令。

```bash
pnpm --dir apps/grade-archive build
pnpm agents:install
```

| 命令 | 用途 |
| --- | --- |
| `pnpm check` | 检查类型，运行 Rust、前端、接口兼容性和网络测试，构建生产版本 |
| `pnpm --dir apps/grade-archive test:e2e` | 用 Playwright 测试首次使用和各页面的操作 |
| `pnpm release:mac` | 为当前 Mac 架构生成 DMG 和 SHA-256 校验文件，输出到 `outputs/release` |
| `pnpm --dir apps/grade-archive uninstall-agent` | 卸载本机启动项和域名组件，保留个人数据 |

## 代码位置

- [后端](apps/grade-archive/backend)使用 Axum、Tokio 和 SQLite。教务、学习通、邮箱与网络逻辑按模块维护。
- [网页](apps/grade-archive/src/client)包含 React 界面和浏览器缓存。
- [平台组件](packages/network)包含 macOS 监听器、Wi-Fi 授权工具和独立的网络命令行工具。`pnpm network:login` 和 `pnpm network:web` 可以单独使用。正常安装后由 Rust 服务管理自动登录。
- [旧版对照测试](apps/grade-archive/tests/reference)保留迁移前的实现，用于校验接口和数据库行为。安装包只包含生产运行所需文件。

Windows 源码安装使用当前用户的启动项和 DPAPI。Linux 可以在本地查看历史数据和试算成绩，依赖系统凭据或网络控制的操作会返回 `PLATFORM_UNSUPPORTED`。
