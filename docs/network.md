# 网络与认证

[设计规范](README.md) · [账号边界](data.md#账号边界) · [独立网络工具](../packages/network/README.md)

## 请求走哪条线路

| 请求 | 选择方法 | 失败处理 |
| --- | --- | --- |
| 教务、MY、邮箱等校内服务 | 按服务检查直连。用户开启校外自动访问后，只有直连不可用的服务才尝试已验证的 [WebVPN 会话](../apps/grade-archive/backend/src/webvpn/routing.rs) | 切网后重新探测。已经提交的发信、套餐变更或设备下线请求超时，先核对结果，不能换线重发 |
| 校园网与宿舍网认证 | 用当前物理接口和本次门户上下文直接访问认证入口，独立于 WebVPN | 无法确认当前网络或读取网卡时停止自动认证，保留明确的权限或连接提示 |
| 学习通、GitHub 和软件更新 | 各自使用原有网络配置 | 由相应服务报告连接失败，不把请求转给学校门户 |

## 认证与在线状态

[校园门户](../crates/bjut-sdk/src/network/portal.rs)和[宿舍门户](../crates/bjut-sdk/src/network/dorm.rs)分别实现本网络的会话核验。普通热点能访问互联网时显示「已联网」，只有对应门户确认会话后才能显示认证通过。

1. [识别当前接口](../apps/grade-archive/backend/src/network/wifi.rs)。保存网络身份和本轮检查编号。切网或换号后丢弃旧结果，重新读取当前凭据。只凭钥匙串服务名无法可靠区分多个账号。
2. 校园网按当前门户的响应判断登录状态。宿舍网重新读取入口参数和 `loadConfig`，由配置决定账号后缀、端口和认证方式。识别不了的配置要报错。登录返回成功后再查在线会话，旧入口的地址和网卡标识不得跨网络复用。
3. [桌面服务](../apps/grade-archive/backend/src/network/mod.rs)合并并发认证请求，通过事件流向侧栏和网络页推送同一份状态。错误凭据限制自动重试。暂停自动联网同时作用于校园网和宿舍网，关闭网页后仍保留，手动联网仍可用。

[流量提醒](../apps/grade-archive/backend/src/network/traffic.rs)按本机网卡统计，可能包含局域网流量。余额、套餐和计费用量以网络自助服务为准。设备列表的离线副本仅保留地址末尾信息。

## 运行和验收

桌面安装由 `bjut-server` 负责网络监听。[独立工具](../packages/network/src)保留命令行、网页和单独部署的后台任务。两套自动联网任务只启用一套。[账号选择](../packages/network/src/credentials.mjs)传入明确账号时只查该条凭据，缺失时报告未配置。

在仓库根目录运行 `pnpm network:test`，其中的[协议对照测试](../tools/network-contract.test.mjs)使用[共享样本](../crates/bjut-sdk/tests/fixtures/network.json)核对 Node.js 与 Rust 对同一输入的解释。用 `cargo test --locked -p bjut-sdk` 检查 SDK。 [浏览器测试](../apps/grade-archive/tests/e2e/network-events.spec.mjs)使用隔离服务核对事件。真实 Wi-Fi 权限、校园网与宿舍网互切、唤醒后重连需要在相应设备和网络上分别验收。

诊断记录可保留错误类型、阶段和耗时。测试样本、截图和日志不带真实账号、密码、Cookie、令牌、完整设备地址或含身份参数的链接。
