# BJUT

仅在本机运行的个人成绩历史网页。课程历史来自教务系统同步。macOS 使用钥匙串保存教务密码，Windows 使用当前用户 DPAPI 加密保存。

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

在「成绩明细 → 测试成绩」中，已出分课程预填原成绩，也可以按学期添加课程和学分。修改分数后，页面会显示新的累计加权平均分和变化值。留空的课程不计入总分和学分，填 0 分则计入学分。测试记录单独保存在本机，重置分数会恢复原成绩并清空新增课程的测试分。

展开未读邮件并成功读取正文后，应用会向 MY 邮箱写入已读状态。同步失败时可在正文上方重试。

真实教务同步需要先在设置页保存账号密码。解析器已按北工大当前正方登录页和标准成绩接口实现；学校页面字段变化时，同步会明确失败并保留已有历史数据。

## 学习通资料下载

在「设置 → 学习通账号」保存手机号和学习通密码，再打开侧栏「学习通资料」选择课程下载。

在「在学课程」中批量查询或下载，也可以在「全部课程」中搜索并展开单门课程。勾选「资料」「作业」「章节」中的任意几项，点击「查询」更新目录。展开课程后，可以勾选整个文件夹或单个文件，点击「下载所选」。并发数和下载范围按账号保存，浏览器会记住搜索词、已展开的文件夹和勾选的文件。

默认并发查询 3 门课程，可调整为 1–6 门。扫描完成后逐个下载文件。右上角可暂停、继续或取消任务。服务重启后需要重新发起任务，已下载且校验通过的文件会自动跳过。

默认下载目录为 `Desktop/BJUT/课程名称`。资料保留原目录结构，作业按名称分目录保存题目文本、题图和允许下载的附件。限时或未开放的作业会标为不可下载。章节正文、插图和允许下载的附件按章、节和分页保存到课程的「章节」目录。视频和互动任务仍需在学习通中完成。同名文件另存，已有文件保留。

账号密码在首次登录成功后保存到用户数据目录的 `learning/credentials.json`。macOS/Linux 文件权限为 0600、目录权限为 0700；Windows 使用当前用户数据目录的权限。服务启动时后台自动登录，下载前自动重新认证。凭据文件位于程序安装目录之外，更新不会覆盖。遇到验证码或二次认证会提示，不自动绕过。

已通过解析、递归分页、文件完整性和页面交互测试。2026-09-16 本机验收：计算机系统结构Ⅱ的 6 份 PPTX 全部下载成功、ZIP 内部结构完整；再次运行下载 0 份、跳过 6 份、错误 0。


## 校园与宿舍网络

「网络」页面与侧栏共享实时状态。连接 `bjut_wifi` 时使用 `wlgn.bjut.edu.cn`；连接 `bjut-sushe-*` 时使用 `http://10.21.221.98/a79.htm`。后台监听网络变化，使用已保存的账号密码按需认证；宿舍账号后缀从门户配置读取，当前为 `@campus`。

“校园认证已通过”和“宿舍认证已通过”均来自对应门户的会话核验。普通热点外网可用只显示“已联网”。自动认证不切换到其他 Wi-Fi，用户点击“立即联网”仍可显式发起连接。认证检查、结果和错误会通过 SSE 同步到页面，无需手动刷新。
