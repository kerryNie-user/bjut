# 成绩档案

仅在本机运行的个人成绩历史网页。课程历史来自教务系统同步或手动导入的 Excel/CSV，教务密码保存在 macOS 钥匙串。

## 开发

```bash
pnpm install
pnpm dev
```

网页：`http://127.0.0.1:4318`  
API：`http://127.0.0.1:4319`

## 生产运行

```bash
pnpm check
pnpm start
```

网页：`http://127.0.0.1:4319`

## 登录时启动

```bash
pnpm build
pnpm install-agent
```

安装脚本会把构建产物和运行依赖复制到 `~/Library/Application Support/GradeArchive/app`，避免 macOS 后台进程读取 Documents 目录时受隐私权限限制。

卸载：

```bash
pnpm uninstall-agent
```

## 本地数据

- 数据库：`~/Library/Application Support/GradeArchive/grades.sqlite`
- 日志：`~/Library/Application Support/GradeArchive/server.log`
- 错误日志：`~/Library/Application Support/GradeArchive/server-error.log`
- 密码：macOS 钥匙串项目 `cn.local.grade-archive`

设置页可导出课程 CSV 或完整 JSON 备份。备份不包含密码和教务 Cookie。

真实教务同步需要先在设置页保存账号密码。解析器已按北工大当前正方登录页和标准成绩接口实现；学校页面字段变化时，同步会明确失败并保留已有历史数据。
