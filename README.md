# BJUT App

北工大本地工具的统一仓库。它把成绩归档与校园网络登录组织为一个产品工程，并保留两个模块清晰的业务边界。

## 结构

- `apps/grade-archive`：成绩历史、同步、导入导出与加权统计。
- `packages/network`：校园网与宿舍网的认证、状态检测和后台自动登录。

在 macOS 上，两者共用 `cn.local.grade-archive` 的钥匙串凭据。网络模块不保存独立密码；修改任一入口的账号或密码后，另一个模块会使用同一份凭据。

## 平台状态

- macOS：成绩、钥匙串、校园网控制、自启动和 `bjut.com` 本地域名均可用。
- Windows/Linux：成绩历史、统计、导入导出和平台原生数据目录已适配；安全凭据、校园网控制、自启动和本地域名尚未实现，相关写操作会明确返回 `PLATFORM_UNSUPPORTED`。
- Windows/Linux 支持目前由注入平台的自动化测试验证，仍需在真实系统完成安装与运行验收。

## 使用

```bash
pnpm install
pnpm grades:dev
pnpm network:login
```

安装后台任务后，成绩网页使用 `http://bjut.com`；故障恢复地址为 `http://127.0.0.1:4319`。

网络模块的本地操作页：

```bash
pnpm network:web
```

安装两个后台任务：

```bash
pnpm agents:install
```

首次安装会请求一次 macOS 管理员授权，用于配置本地域名和本机 80 端口代理。之后可在设置页修改域名并重启服务。

卸载成绩后台服务和本地域名组件：

```bash
pnpm --dir apps/grade-archive uninstall-agent
```

完整检查：

```bash
pnpm check
```

## 桌面 App 演进

现阶段保留 React/Fastify 的本地界面和网络后台任务。平台路径与系统服务已经分层；后续在 `apps/desktop` 中加入 Tauri 外壳，由它提供各系统的安全凭据、自动启动和网络控制实现，领域代码和本地数据格式不变。
