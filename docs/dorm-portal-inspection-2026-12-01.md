# 宿舍认证门户 curl 核验（2026-12-01）

本次仅执行页面、静态资源、配置和当前会话查询；没有调用登录、注销、修改密码或运营商绑定接口，没有读取已保存账号密码，没有修改 Clash 或网络设置。

## 页面地址与后缀

| 实际请求路径 | HTTP | 实际响应内容 |
|---|---:|---|
| `http://10.21.221.98/a79.htm` | 200 | GB2312/GB18030 编码的“上网登录页”，带动态本机 IP 等参数 |
| `/` | 200 | 同类登录模板 |
| `/a79.html` | 200 | 同类登录模板；响应含动态参数，原始字节不保证相同 |
| `/a80.htm` | 200 | gzip 压缩的 CSS；解压后与 `/b80.css` 完全相同，7200 字节 |
| `/a78.htm` | 200 | gzip 压缩的错误提示脚本；解压后与 `/a78.js` 完全相同，5135 字节 |
| `/a41.js?version=1795400726708` | 200 | 页面初始化、配置加载、状态查询和资源调度脚本 |
| `/a40.js` | 200 | 打包后的业务脚本，内含登录和账号后缀构造，版本 `4.2.1` |

`a79.htm` 是页面资源名，不是账号后缀。`.htm` 是 HTML 文件常用扩展名；这个设备的实际资源映射还会让部分其他扩展名返回已有资源，因此不能仅凭 HTTP 200 或扩展名判断得到的是登录页面。没有枚举其他无关编号、端口或账号。

## 当前配置与实际界面

根据当前物理 Wi-Fi 地址，按页面脚本向 `http://10.21.221.98:801/eportal/portal/page/loadConfig` 发送只读查询，返回 `code=1`。

| 配置项 | 实测值 | 作用 |
|---|---|---|
| `account_suffix` | `@campus` | 当前默认账号后缀 |
| `account_prefix` | `0` | 不额外添加页面定义的设备前缀 |
| `login_method` | `1` | 使用 portal 认证接口 |
| `ep_http_port` | `801` | portal API 端口 |
| `check_online_method` | `1` | 使用 Radius 在线查询 |
| `en_md5` | `0` | 当前配置未开启页面的 MD5 分支 |
| `password_cut` | `0` | 当前配置未开启密码截取 |
| `program_index` | `h8UG1V1684828380` | 下发的页面方案 |
| `page_index` | `6sfAHy1727449545` | 下发的页面索引 |

账号形式是 `学号@campus`。自动客户端应在没有后缀时按配置追加，避免把已经带 `@campus` 的账号重复拼接，也不要把其他显式后缀直接拼成双重后缀。

HTML 的“哆点参数”中另有 `carrier` 字符串，列出校园用户、`@dx`（校园电信）、`@lt`（校园联通）等。这些是客户端配置项；当前发布的 `pc.js` 没有 `ISP_select`、`ISP_radio` 或运营商选项，所检查的网页业务脚本也没有读取该 `carrier` 变量。因此当前网页的有效默认值以 `loadConfig.account_suffix=@campus` 为准，不能据此宣称其他账号后缀已可用。本次没有尝试任何账号后缀登录。

## 自动认证应复现的流程

1. 连接宿舍 Wi-Fi 后获取当前入口页面，读取最新本机 IP、MAC、VLAN，并保留入口 URL 中的上下文参数。不能复用切网前页面里的旧 IP。
2. 查询 `/eportal/portal/page/loadConfig`。此接口的 `wlan_user_ip` 使用点分 IP 字符串的 Base64；配置决定后缀、端口和认证方式。
3. 需要认证时按页面逻辑请求 `:801/eportal/portal/login`，核心字段为 `login_method=1`、`user_account=学号@campus`、`user_password`、点分格式的 `wlan_user_ip`、MAC、AC 上下文与 `jsVersion=4.2.1`。本次只核对请求构造代码，没有执行此步骤。
4. 通过 `/eportal/portal/online_list` 核验当前连接，不能用外网连通或页面 HTTP 200 代替认证成功。

当前配置的在线查询参数：

- `user_account`、`user_password` 都为空。
- `wlan_user_mac` 为大写、无冒号的 MAC。
- `wlan_user_ip`、`curr_user_ip` 均为 IPv4 转成的 **uint32 整数**，不是点分字符串，也不是 Base64。
- 支持页面使用的 JSONP 回调字段和版本字段。

当前物理接口地址与新页面返回的地址核对一致。绑定 `en0`、使用 `curl --noproxy '*'` 访问上述只读在线接口，返回 `result=1`、`msg=获取用户在线信息成功！`。这证明本次查询时当前宿舍会话在线，不证明本工具已经完成一次新的账号密码认证。

同设备的 `/drcom/chkstatus` 返回 `result=0`；页面下发 `check_online_method=1`，因此应以页面选用的 Radius 查询分支为准。

## 与当前项目的差异

- 现有 `dorm.bootstrap()` 从真实配置取后缀的方向正确，本次确认实际值也是 `@campus`。
- `dorm.status()` 当前发送点分 IP，并使用固定账号/密码占位值，与当前页面在线查询参数不一致。
- `LoginService` 的宿舍认证成功复核目前使用通用外网探针，尚未接入该 Radius 会话验证。
- 当前宿舍 Wi-Fi 的本地 API 曾显示 `environment=dorm` 但 `portalUrl=null`、`verification=internet`，说明不能只靠外网重定向发现入口，需要把已确认的宿舍入口接入当前连接识别。
- `parseLanding()` 尚未采用入口 URL 中的 IP、MAC、AC 等参数；页面脚本优先使用这些参数，再回退到 HTML 变量。

本轮为协议调查，业务源码和已安装后台未改动。

## 可复查的只读命令

```sh
curl --noproxy '*' --interface en0 --compressed \
  --connect-timeout 3 --max-time 8 \
  'http://10.21.221.98/a79.htm'

curl --noproxy '*' --interface en0 --compressed \
  --connect-timeout 3 --max-time 8 \
  'http://10.21.221.98/a41.js?version=1795400726708'
```

这些页面需处在能够访问该校内地址的网络。在线状态响应可能包含会话身份信息，复查时只输出必要的 `result` 和 `msg`，不要将完整响应公开。
