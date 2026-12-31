# BJUT Network

BJUT Network 是一个面向配备 Apple 芯片的 Mac 和 Windows 的北工大校园网与宿舍网自动登录工具。它提供本地网页和命令行两种入口，会先检查是否已经联网，再动态识别门户并选择对应协议。

支持的环境：

- 校园旧 Dr.COM：`wlgn.bjut.edu.cn/drcom/`
- 宿舍 Dr.COM ePortal：`bjut-sushe-*` 使用 `http://10.21.221.98/a79.htm`，从门户动态读取客户端 IP、端口、账号后缀和登录方式

## 网页一键登录

双击：

```text
bjut-network-web.command
```

程序会启动一个仅监听 `127.0.0.1` 的本地后端并自动打开操作页。校园网和宿舍网使用「设置 → 账号与密码 → 校园网」中保存的账号。2.4 GHz 和 5 GHz 宿舍 Wi-Fi 使用同一套凭据。

本地页面具有以下安全边界：

- 浏览器不会直接访问学校私网接口，所有认证由本机后端完成。
- 后端只监听回环地址，不接受局域网连接。
- 每次启动使用随机请求令牌，并拒绝跨站来源。
- 后端不把安全存储中的账号或密码返回给网页。
- 关闭启动器的终端窗口即停止本地后端，不会安装常驻服务。

## 安全设计

- macOS 通过 `security` 工具读写钥匙串；Windows 通过当前用户 DPAPI 加密 `%LOCALAPPDATA%\GradeArchive\network-protected.json`。
- 与 BJUT 客户端共用校园网凭据。升级会自动复制一次旧版凭据。如果联网密码不同，请在「设置 → 账号与密码 → 校园网」更新。工具不会读取教务或 MY 密码。
- 配置、状态文件和日志均不保存账号或密码。
- 登录请求本身由学校门户规定为 HTTP，工具不会把含凭据的完整 URL 输出到终端或日志。
- 每次登录只提交一次密码。遇到传输错误，请先检查当前登录状态。

安全存储位置：

```text
Service: cn.local.grade-archive.network
Account: 校园网账号
Windows: %LOCALAPPDATA%\GradeArchive\network-protected.json
```

## 首次设置

双击：

```text
bjut-network-setup.command
```

macOS 会依次显示账号和隐藏密码输入框。也可以在终端运行：

```bash
node bin/bjut-network.mjs setup
```

如果 macOS 阻止首次双击，可在终端中执行相同的 `.command` 文件。

Windows 请在 BJUT 的「设置 → 账号与密码 → 校园网」中保存账号密码。

## 手动登录

双击：

```text
bjut-network.command
```

或运行：

```bash
node bin/bjut-network.mjs login
```

行为：

1. 已知 BJUT Wi-Fi 直接检查对应门户会话；会话已在线时退出，不读取密码或重复认证。
2. 其他连接通过强制门户跳转识别环境，不把普通外网连通当作宿舍认证成功。
3. 从系统安全存储读取同一套账号密码；宿舍后缀按门户配置补齐（当前为 `@campus`），已有匹配后缀不会重复添加。
4. 提交认证后再次核验门户会话，通过后才报告成功并保存不含凭据的上下文。

宿舍查询按页面下发的方式调用 `:801/eportal/portal/online_list`，空账号/密码、MAC 大写、IP 转为无符号整数；登录提交的 IP 仍使用点分形式。宿舍请求使用当前 Wi-Fi 的源地址。切换网络导致地址变化时，工具会停止使用旧的登录信息。

## 状态与测试

```bash
node bin/bjut-network.mjs status
node bin/bjut-network.mjs test
```

`test` 只检查联网状态、门户类型和系统凭据是否已配置，不会登录或注销。

## 注销

```bash
node bin/bjut-network.mjs logout
```

只有显式运行此命令才会注销。工具不会自动注销。

## 后台自动登录

macOS 在仓库根目录安装统一后台服务：

```bash
pnpm agents:install
```

成绩服务负责监听系统网络变化、识别 BJUT 网络和触发认证，并将变化通过 SSE 推送到页面。安装器同步 `~/Library/Application Support/BJUT Network/runtime/`，构建 `network-watch`，停用旧的 `cn.edu.bjut.network.autologin` 每分钟任务；不改动现有 Wi-Fi 名称授权工具，也不重建它的授权身份。构建监听器需要 Xcode Command Line Tools。

不要在新版 macOS 统一服务之外再执行 `node bin/bjut-network.mjs install-agent`，该命令仍是旧的独立定时模式，会造成两个认证来源。

Windows 仍使用独立网络启动器；仓库根目录的 `pnpm agents:install` 会自动安装它。运行副本位于 `%LOCALAPPDATA%\BJUT Network\runtime`，通过 `HKCU Run` 和隐藏的 `wscript.exe` 启动，不显示终端窗口。

当前 macOS 网络事件和认证日志随统一服务保存：

```text
~/Library/Application Support/GradeArchive/server.log
~/Library/Application Support/GradeArchive/server-error.log
```

旧版网络日志保留在 `~/Library/Logs/BJUT Network.log` 和 `BJUT Network.error.log`，升级后的新事件应查看统一服务日志。Windows 日志位于 `%LOCALAPPDATA%\BJUT Network\network.log` 和 `network-error.log`。

卸载 macOS 统一后台服务：

```bash
pnpm --dir apps/grade-archive uninstall-agent
```

`node bin/bjut-network.mjs uninstall-agent` 仅适用于旧版独立模式或 Windows；它会删除独立运行副本，不应在新版 macOS 统一服务运行期间调用。卸载不删除安全存储中的凭据。

## 全部命令

```text
bjut-network setup
bjut-network login [--non-interactive]
bjut-network status
bjut-network logout
bjut-network test
bjut-network install-agent
bjut-network uninstall-agent
bjut-network web
```

## 故障排查

### 未发现认证门户

先确认电脑已连接北工大 Wi-Fi。独立 Node 工具会指定 Wi-Fi 源地址，不会暂停代理或切换 TUN。如果 VPN 限制本地网络访问，请检查局域网权限。

### 凭据读取失败

macOS 可重新运行 `setup`；Windows 请在 BJUT 的「设置 → 账号与密码 → 校园网」中重新保存账号密码。

### 后台登录没有执行

检查错误日志和 LaunchAgent：

```bash
tail -n 50 "$HOME/Library/Application Support/GradeArchive/server-error.log"
launchctl print "gui/$(id -u)/cn.local.grade-archive"
```

### 修改密码

macOS 再次运行 `setup`；Windows 在 BJUT 的「设置 → 账号与密码 → 校园网」中输入新密码，新的凭据会覆盖旧值。
