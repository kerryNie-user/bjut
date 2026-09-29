# BJUT

仅在本机运行的个人成绩历史网页。课程历史来自教务系统同步或手动导入的 Excel/CSV。macOS 使用钥匙串保存教务密码，Windows 使用当前用户 DPAPI 加密保存。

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

## 登录时启动

```bash
pnpm build
pnpm install-agent
```

macOS 安装脚本会把构建产物和运行依赖复制到 `~/Library/Application Support/GradeArchive/app`。Windows 使用 `HKCU Run` 和隐藏的 `wscript.exe` 启动器，不显示终端窗口；首次写入本地域名时会请求管理员授权。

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
- Windows 密码：当前用户 DPAPI 加密文件 `%LOCALAPPDATA%\GradeArchive\credentials.json`

设置页可导出课程 CSV 或完整 JSON 备份。备份不包含密码和教务 Cookie。

真实教务同步需要先在设置页保存账号密码。解析器已按北工大当前正方登录页和标准成绩接口实现；学校页面字段变化时，同步会明确失败并保留已有历史数据。

## 学习通资料下载

在「设置 → 学习通账号」保存手机号和学习通密码，再打开侧栏「学习通资料」选择课程下载。
下载范围是课程内的「资料」和其中的子文件夹，不包括「教师课件」或章节任务。
文件保存到当前系统用户的 `Desktop/BJUT/课程名称`，保留资料子文件夹结构。
文件保留原名，同名冲突使用数字序号避免覆盖；下载校验记录放在应用数据目录；每次下载前校验已有文件的大小与 SHA-256，完整文件自动跳过，损坏或未完成文件重新下载。
下载任务在后台执行，可以取消；重新选择课程下载即可重试，已经完成的文件保留。
账号密码在首次登录成功后保存到用户数据目录的 `learning/credentials.json`。macOS/Linux 文件权限为 0600、目录权限为 0700；Windows 使用当前用户数据目录的权限。服务启动时后台自动登录，下载前自动重新认证。凭据文件位于程序安装目录之外，更新不会覆盖。遇到验证码或二次认证会提示，不自动绕过。

已通过解析、递归分页、文件完整性和页面交互测试。2026-09-16 本机验收：计算机系统结构Ⅱ的 6 份 PPTX 全部下载成功、ZIP 内部结构完整；再次运行下载 0 份、跳过 6 份、错误 0。
