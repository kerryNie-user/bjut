# BJUT 设计规范

桌面网页调用本机 HTTP 接口，桌面后端和 [CLI](../apps/cli/README.md) 分别直接调用 [BJUT SDK](../crates/bjut-sdk/README.md) 和 [学习通 SDK](../crates/chaoxing-sdk/README.md)。两套 SDK 各自维护会话，可以脱离桌面服务和应用数据库运行。桌面和 CLI 通过 [bjut-profile](../apps/profile/src) 选择本机账号。

[模块依赖与独立验证](sdk-architecture.md)说明哪些代码属于 SDK、何时读取本机凭据，以及如何在工作区外编译示例。

## 按改动查找

| 要改的内容 | 设计依据 | 回归检查 |
| --- | --- | --- |
| 导航、首次引导、响应式布局 | [桌面布局与交互](interface.md) | [首次登录和重开](../apps/grade-archive/tests/e2e/grade-archive.spec.ts)、[引导定位与跳过](../apps/grade-archive/tests/e2e/guide.spec.ts) |
| 控件、弹窗、操作反馈 | [控件状态与用法](../apps/grade-archive/src/client/components/ui/README.md) | [组件引用检查](../apps/grade-archive/scripts/check-ui.mjs)、[焦点与通知](../apps/grade-archive/tests/e2e/ui.spec.ts) |
| 账号、缓存、考试、邮件、学习通 | [账号、缓存与任务](data.md) | [考试去重](../apps/grade-archive/tests/e2e/exam-marks.spec.ts)、[邮件会话](../apps/grade-archive/tests/e2e/mail-conversations.spec.ts)、[下载任务](../apps/grade-archive/backend/src/learning/tests.rs) |
| 请求线路、门户认证、联网状态 | [网络与认证](network.md) | [事件推送](../apps/grade-archive/tests/e2e/network-events.spec.mjs)、[独立工具测试](../packages/network/test) |
| 构建、安装、升级、回退 | [桌面服务手册](../apps/grade-archive/README.md) | [接口兼容](../apps/grade-archive/tests/compatibility.mjs)、[双平台工作流](../.github/workflows/native-release.yml) |

## 维护方式

在[根目录](../README.md#从源码运行)安装依赖。在桌面目录执行 `pnpm typecheck` 检查类型和组件引用，执行 `pnpm test:e2e` 在临时数据库上测试交互。模拟数据可以验证页面和接口，系统凭据、原生安装与真实校园网络分别验收。

行为变更时，把规则、实现入口和回归用例一起更新。截图使用示例数据。单次排障日志、交接记录和个人安装路径留在仓库外。旧版数据库兼容逻辑、更新简介、许可和[对照样本](../apps/grade-archive/tests/reference)随对应功能维护。
