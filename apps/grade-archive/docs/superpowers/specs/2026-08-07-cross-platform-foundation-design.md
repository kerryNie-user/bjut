# 跨平台运行基础设计

## 目标

让成绩档案的历史查看、导入导出和核心 API 可以在 macOS、Windows、Linux 上使用同一套代码启动，同时明确隔离尚未移植的平台能力。

## 本期范围

- 数据库默认目录按平台选择：macOS 使用 Application Support，Windows 使用 Local AppData，Linux 使用 XDG data。
- 服务端集中创建凭据、网络和本地域名服务。macOS 保持现有实现；其他平台使用明确的受限实现。
- 非 macOS 平台允许读取历史与设置。安全凭据写入、读取密码和本地域名重启返回 `PLATFORM_UNSUPPORTED`；凭据存在性返回 `false`；网络状态返回未配置的 `unknown` 状态，登录返回 `PLATFORM_UNSUPPORTED`。
- 构建与生产启动脚本只使用 Node API，不依赖 Unix 的 `rm` 或行内环境变量语法。
- 通过向路径函数和 `buildServer()` 注入 `win32`、`linux` 完成模拟验证。

## 非目标

- 不用明文文件代替系统安全凭据存储。
- 不实现 Windows Credential Manager、Linux Secret Service。
- 不实现 Windows WLAN API 或 Linux NetworkManager。
- 不声称模拟测试等同于真实 Windows/Linux 验收。
- 不改变 macOS 已安装服务、`bjut.com` 或现有数据库位置。

## 结构

1. `platform/paths.ts` 只负责平台数据目录计算，不访问文件系统。
2. `platform/services.ts` 只负责按平台选择现有 macOS 实现或受限实现。
3. `buildServer()` 接受可选 `platform`，生产环境默认使用 `process.platform`。
4. `scripts/build-server.mjs` 清理并编译服务端；`scripts/start-server.mjs` 为子进程设置静态资源环境并透传退出码。

## 错误语义

不支持的写操作必须返回 `501 PLATFORM_UNSUPPORTED`。状态读取可以返回准确的“未配置/未知”结构，但不得声称联网控制可用。底层启动、文件和数据库错误继续原样暴露。

## 验证

- 单元测试覆盖三种平台的数据目录。
- API 测试在当前系统中注入 `win32`，验证历史读取正常、不支持操作返回 501。
- 脚本测试验证构建清理与启动环境生成不含 Unix shell 假设。
- macOS 全量检查与现有运行服务继续通过。
