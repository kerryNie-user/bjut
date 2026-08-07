# 成绩档案

仅在本机运行的个人成绩历史网页。课程历史来自教务系统同步或手动导入的 Excel/CSV。macOS 使用钥匙串保存教务密码；Windows/Linux 的安全凭据后端尚未实现。

## 开发

```bash
pnpm install
pnpm dev
```

网页：`http://127.0.0.1:4318`  
API：`http://127.0.0.1:4319`

安装本地域名后，开发网页也可通过 `http://bjut.com:4318` 访问。

## 生产运行

```bash
pnpm check
pnpm start
```

网页：`http://127.0.0.1:4319`

安装后台任务后，生产网页通过 `http://bjut.com` 访问；设置页可以修改该域名并重启服务。域名应用成功后，后台会等待 5 秒再重启，让页面先切换到新地址。`http://127.0.0.1:4319` 始终作为故障恢复入口。

## macOS 登录时启动

```bash
pnpm build
pnpm install-agent
```

安装脚本会把构建产物和运行依赖复制到 `~/Library/Application Support/GradeArchive/app`，避免 macOS 后台进程读取 Documents 目录时受隐私权限限制。首次安装还会请求一次管理员授权，将所选域名写入受管理的 hosts 区段，并安装仅监听 `127.0.0.1:80` 的系统 Apache 代理。

重复安装会保留当前已经应用的本地域名，不会重置为 `bjut.com`。

只修复本地域名组件：

```bash
pnpm install-domain
```

卸载会停止并删除用户 LaunchAgent、系统 Apache 代理、hosts 区段、特权助手和免密 sudo 规则：

```bash
pnpm uninstall-agent
```

## 本地数据

- macOS 数据库：`~/Library/Application Support/GradeArchive/grades.sqlite`
- Windows 数据库：`%LOCALAPPDATA%\GradeArchive\grades.sqlite`
- Linux 数据库：`$XDG_DATA_HOME/GradeArchive/grades.sqlite`，未设置 XDG 时使用 `~/.local/share/GradeArchive/grades.sqlite`
- 日志：`~/Library/Application Support/GradeArchive/server.log`
- 错误日志：`~/Library/Application Support/GradeArchive/server-error.log`
- macOS 密码：钥匙串项目 `cn.local.grade-archive`

设置页可导出课程 CSV 或完整 JSON 备份。备份不包含密码和教务 Cookie。

真实教务同步需要先在设置页保存账号密码。解析器已按北工大当前正方登录页和标准成绩接口实现；学校页面字段变化时，同步会明确失败并保留已有历史数据。
