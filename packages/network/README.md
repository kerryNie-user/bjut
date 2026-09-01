# BJUT Network

BJUT Network 是一个面向 macOS 和 Windows 的北工大校园网与宿舍网自动登录工具。它提供本地网页和命令行两种入口，会先检查是否已经联网，再动态识别门户并选择对应协议。

支持的环境：

- 校园旧 Dr.COM：`wlgn.bjut.edu.cn/drcom/`
- 宿舍 Dr.COM ePortal：动态发现 `a79.htm`、网关、客户端 IP、端口、账号后缀和登录方式

## 网页一键登录

双击：

```text
bjut-network-web.command
```

程序会启动一个仅监听 `127.0.0.1` 的本地后端并自动打开操作页。凭据与本机“加权成绩”服务共用同一份系统安全存储；在任一服务更新账号或密码后，另一个服务会立即使用新凭据。2.4 GHz 和 5 GHz 宿舍 Wi-Fi 使用同一套凭据。

本地页面具有以下安全边界：

- 浏览器不会直接访问学校私网接口，所有认证由本机后端完成。
- 后端只监听回环地址，不接受局域网连接。
- 每次启动使用随机请求令牌，并拒绝跨站来源。
- 后端不把安全存储中的账号或密码返回给网页。
- 关闭启动器的终端窗口即停止本地后端，不会安装常驻服务。

## 安全设计

- macOS 通过 `security` 工具读写钥匙串；Windows 通过当前用户 DPAPI 加密 `%LOCALAPPDATA%\GradeArchive\credentials.json`。
- 凭据与“加权成绩”服务共享，不写入普通配置、状态或日志文件。
- 配置、状态文件和日志均不保存账号或密码。
- 登录请求本身由学校门户规定为 HTTP，工具不会把含凭据的完整 URL 输出到终端或日志。
- 密码错误时立即停止，不会持续重试；网络瞬时错误最多尝试三次。

安全存储位置：

```text
Service: cn.local.grade-archive
Account: 教务账号
Windows: %LOCALAPPDATA%\GradeArchive\credentials.json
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

Windows 请在成绩档案设置页保存账号密码，网络模块会直接读取同一份 DPAPI 凭据。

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

1. 已经联网时直接退出，不发送认证请求。
2. 未联网时读取强制门户跳转。
3. 自动区分校园和宿舍协议。
4. 从系统安全存储读取同一套账号密码。
5. 登录成功后保存不含凭据的门户上下文，供显式注销使用。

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

先完成凭据设置，并分别在校园和宿舍使用手动登录验证。确认稳定后安装：

```bash
node bin/bjut-network.mjs install-agent
```

安装过程会：

- 将运行副本复制到 `~/Library/Application Support/BJUT Network/runtime/`
- 创建 `~/Library/LaunchAgents/cn.edu.bjut.network.autologin.plist`
- 登录系统时运行一次，此后每 60 秒检查一次
- 使用 `login --non-interactive`，后台永不弹出凭据输入框

Windows 会把运行副本复制到 `%LOCALAPPDATA%\BJUT Network\runtime`，通过 `HKCU Run` 和隐藏的 `wscript.exe` 启动器运行，不显示终端窗口。

日志位置：

```text
~/Library/Logs/BJUT Network.log
~/Library/Logs/BJUT Network.error.log
%LOCALAPPDATA%\BJUT Network\network.log
%LOCALAPPDATA%\BJUT Network\network-error.log
```

卸载后台登录：

```bash
node bin/bjut-network.mjs uninstall-agent
```

卸载会删除后台启动项和运行副本，但保留系统凭据。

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

确认电脑已连接北工大 Wi-Fi。若使用 Clash，学校域名和私有网段需要直连；本工具自身的 Node HTTP 请求不会主动使用系统代理。

### 凭据读取失败

macOS 可重新运行 `setup`；Windows 请在成绩档案设置页重新保存账号密码。

### 后台登录没有执行

检查错误日志和 LaunchAgent：

```bash
tail -n 50 "$HOME/Library/Logs/BJUT Network.error.log"
launchctl print "gui/$(id -u)/cn.edu.bjut.network.autologin"
```

### 修改密码

macOS 再次运行 `setup`；Windows 在成绩档案设置页输入新密码，新的凭据会覆盖旧值。
