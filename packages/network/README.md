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

本地网页只监听 `127.0.0.1`。每次启动生成随机请求令牌，拒绝跨站来源。浏览器只访问本地服务，凭据由后端读取。关闭启动器的终端窗口即可停止网页服务。

## 账号与认证

校园网和宿舍网共用校园网凭据，2.4 GHz 和 5 GHz 使用同一配置。教务与 MY 密码各自独立。使用 BJUT 桌面应用时，请在「设置 → 账号与密码 → 校园网」中维护账号。多账号环境下，可为独立工具指定 `BJUT_NETWORK_USERNAME`。指定的条目不存在时，工具报告未配置，空字符串表示不选择账号。

| 系统 | 安全存储 |
| --- | --- |
| macOS | 钥匙串服务 `cn.local.grade-archive.network`，账号名为校园网账号 |
| Windows | 当前用户的 DPAPI 加密文件 `%LOCALAPPDATA%\GradeArchive\network-protected.json` |

工具先识别门户，再按门户要求通过 HTTP 提交认证。每次登录只提交一次密码。遇到传输错误先查询当前状态。诊断输出不得包含密码或完整的认证地址。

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

选择一种后台运行方式，避免重复提交认证。表中的桌面命令在仓库根目录执行，独立命令在 `packages/network` 中执行。

| 方式 | 安装及运行 | 移除启动项 |
| --- | --- | --- |
| BJUT 桌面服务 | 完成应用构建后运行 `pnpm agents:install`。macOS 和 Windows 均由 `bjut-server` 负责联网和状态推送 | `pnpm --dir apps/grade-archive uninstall-agent` |
| 仅使用独立工具 | `node bin/bjut-network.mjs install-agent`。macOS 使用 LaunchAgent，Windows 使用当前用户登录启动项 | `node bin/bjut-network.mjs uninstall-agent` |

Windows 桌面服务安装脚本会停用旧版独立网络启动项。独立工具卸载时会移除它的运行副本，保留系统凭据。两套实现的入口见 [独立启动脚本](src/agent.mjs)和[桌面启动脚本](../../apps/grade-archive/scripts/install-launch-agent.mjs)。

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

### 凭据读取失败或密码变更

重新保存校园网账号对应的凭据，确认工具选择的账号一致。macOS 可运行 `setup`，Windows 可在桌面应用的「设置 → 账号与密码 → 校园网」更新。

### 后台登录没有执行

先核对当前运行方式，再查看对应日志。桌面服务使用 GradeArchive 数据目录中的 `server.log` 和 `server-error.log`。独立工具在 macOS 使用 `~/Library/Logs/BJUT Network.log` 和 `BJUT Network.error.log`，在 Windows 使用 `%LOCALAPPDATA%\BJUT Network` 下的 `network.log` 和 `network-error.log`。
