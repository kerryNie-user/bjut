# BJUT App

北工大本地工具的统一仓库。它把成绩归档与校园网络登录组织为一个产品工程，并保留两个模块清晰的业务边界。

## 结构

- `apps/grade-archive`：成绩历史、同步、导入导出与加权统计。
- `packages/network`：校园网与宿舍网的认证、状态检测和后台自动登录。

两者共用 `cn.local.grade-archive` 的 macOS 钥匙串凭据。网络模块不保存独立密码；修改任一入口的账号或密码后，另一个模块会使用同一份凭据。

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

现阶段保留 React/Fastify 的本地界面和网络后台任务，避免为了桌面壳重写已经验证过的认证、同步与钥匙串逻辑。后续在 `apps/desktop` 中加入 Tauri 外壳，由它启动成绩服务并调用网络模块；领域代码和本地数据格式不变。
