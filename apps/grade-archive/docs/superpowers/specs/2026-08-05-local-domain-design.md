# 本地域名与服务重启设计

## 目标

让成绩档案默认通过 `http://bjut.com` 访问，并允许用户在设置页修改本地域名。域名修改后由用户点击“重启服务”使新配置生效，同时保留 `http://127.0.0.1:4319` 作为故障恢复入口。

## 约束

- `bjut.com` 是真实公网域名，必须在本机 hosts 中强制解析到 `127.0.0.1`，不能依赖公网 DNS。
- 主成绩服务继续以当前用户运行，不以 root 运行。
- 只在首次安装时请求 macOS 管理员授权，安装一个 root 所有、参数受限的辅助命令和本地代理 LaunchDaemon。
- 特权组件只允许更新 hosts 中由本应用管理的标记区段；成绩服务通过限定到该固定命令的 sudoers 规则调用它。
- 域名只允许单个 DNS 主机名：ASCII 字母、数字、连字符和点，禁止路径、端口、通配符及公网 IP。

## 组件

1. **设置存储**：增加 `local_domain`，默认 `bjut.com`。
2. **成绩服务 API**：增加读取域名、修改域名和请求重启的本地受保护接口；修改成功只保存配置，不自动中断当前请求。
3. **特权助手**：root 所有的 POSIX shell 命令只接受 `apply <domain>`，独立校验域名并原子替换受管理的 hosts 区段。sudoers 只允许当前用户免密调用该固定命令。
4. **本地代理**：macOS 自带 Apache 由系统 LaunchDaemon 管理，只监听 `127.0.0.1:80` 并转发到 `127.0.0.1:4319`。
5. **设置页**：新增本地域名输入框、当前地址和“重启服务”按钮。重启期间展示明确状态；请求失败显示原始错误，不降级为成功。

## 数据流

1. 设置页读取 `/api/settings`，得到 `localDomain`。
2. 域名输入变化后经现有实时保存机制调用 `PATCH /api/settings/local-domain`。
3. 点击重启调用 `POST /api/settings/restart`。
4. 服务先确认用户 LaunchAgent 存在，再通过受限辅助命令更新 hosts。
5. 服务延迟执行 `launchctl kickstart -k`，由 `KeepAlive` 的 LaunchAgent 拉起新进程；页面使用新域名访问。

## 错误处理

- 域名格式错误返回 `INVALID_REQUEST`。
- 后台服务未安装返回 `SERVICE_RESTART_UNAVAILABLE`；辅助命令或授权配置不可用返回 `PRIVILEGE_HELPER_UNAVAILABLE`。
- hosts、端口或 launchd 操作失败保留系统错误文本并返回失败，不掩盖。
- 更新失败时不改写当前生效域名配置，用户仍可使用 127.0.0.1 入口恢复。

## 测试

- 域名校验接受 `bjut.com`、`grade-archive.local`，拒绝 URL、端口、路径、空值和 IP。
- 设置 API 正确读写域名并拒绝非本地 Origin。
- 特权协议只接受白名单命令和合法域名。
- 设置页在保存、重启成功和重启失败时显示对应状态。
- 现有全量类型检查、单元测试和构建继续通过。
