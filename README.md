# BJUT App

北工大本地工具的统一仓库。它把成绩归档与校园网络登录组织为一个产品工程，并保留两个模块清晰的业务边界。

## 结构

- `apps/grade-archive`：成绩历史、同步、加权试算、学习通资料与作业下载、MY 邮箱。
- `packages/network`：校园网与宿舍网的认证、状态检测和后台自动登录。

在 macOS 上，两者共用 `cn.local.grade-archive` 的钥匙串凭据；在 Windows 上，两者共用当前用户 DPAPI 加密的 `%LOCALAPPDATA%\GradeArchive\credentials.json`。网络模块不保存独立密码；修改任一入口的账号或密码后，另一个模块会使用同一份凭据。

## 平台状态

- macOS：成绩、钥匙串、校园网控制、自启动和 `bjut.com` 本地域名均可用。
- Windows：成绩、DPAPI 凭据、校园网控制、无窗口登录自启动和 `bjut.com` 本地域名均可用。
- Linux：成绩历史、统计、加权试算和平台原生数据目录已适配；平台集成写操作会明确返回 `PLATFORM_UNSUPPORTED`。
- Windows 安装器会注册当前用户启动项并使用隐藏启动器运行；Linux 的平台集成仍只提供明确的不支持响应。

## 使用

需要 Node.js 24 或更高版本，以及 pnpm。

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

安装后台服务：

```bash
pnpm agents:install
```

macOS 由成绩服务统一管理网络状态与自动认证：安装时同步网络模块、构建原生网络事件监听器，并停用旧的每 60 秒运行一次的独立联网任务。连接状态变化会通过 SSE 立即推送到页面；不要再额外运行 `network:install-agent` 添加旧任务。Windows 暂时保留独立网络启动器，`agents:install` 会按平台处理。

安装器保留已安装的 Node 可执行文件路径以及现有 Wi-Fi 名称授权工具，避免重装时改变授权身份。构建 macOS 监听器需要 Xcode Command Line Tools（`xcrun swiftc`）。

首次安装会在需要修改 hosts 时请求管理员授权，用于配置本地域名。之后可在设置页修改域名并重启服务。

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
