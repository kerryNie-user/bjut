# 前端组件约定

- 业务页面、组件和 Hook 统一从 `components/ui` 的公开入口引用控件。缺少所需能力时先扩展库，再由页面调用。不要在页面直接写原生交互控件或引用库的内部文件。
- 操作反馈调用 `useToast().notify`，持续任务使用 `ProgressNotice`。右上角的位置统一由 `NoticeAllocator` 分配。页面不要自己定位通知、叠加提示条或管理通知定时器。
- 上课和考试提醒使用本机后台的系统通知，遵循设置中的独立开关和提前时间。
- 统一通过 `Panel`、`PanelHeading`、`TableFrame`、`ErrorState` 和 `SettingsSection` 构建常用布局。
- 下拉列表、日期选择等浮层共用库内的 `AnchoredPopup`。变更后运行 `pnpm check:ui` 和相关测试，检查宽屏、窄屏和滚动后的布局。
