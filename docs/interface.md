# 桌面布局与交互

[设计规范](README.md) · [控件状态与用法](../apps/grade-archive/src/client/components/ui/README.md) · [邮件与缓存](data.md#邮件)

## 布局

各页面共用同一组[主导航入口](../apps/grade-archive/src/client/components/AppShell.tsx)。宽屏把导航放在左边，窗口较矮时缩小间距、改为两列，最后才允许侧栏滚动。宽度不超过 820 像素时，八个入口移到顶部，排成两行。界面变化以[外框样式](../apps/grade-archive/src/client/shell.css)为准。

按钮的阴影随悬停和按下状态变化，位置和尺寸保持稳定。行内文字操作保持平整，箭头表示展开方向。键盘焦点有清晰的外框。

![宽屏和窄屏的功能引导与操作路径](figures/guide-layout.svg)

| 区域 | 设计约定 | 实现 |
| --- | --- | --- |
| 导航与标题 | 保持入口顺序。周课表、选课和考试共用「课表」入口，在标题旁切换视图 | [课表视图](../apps/grade-archive/src/client/components/ScheduleViews.tsx) |
| 页面内容 | 保留外框，长列表在内容区滚动。切换页面后丢弃旧请求迟到的结果 | [页面切换](../apps/grade-archive/src/client/components/PageTransition.tsx)、[查询](../apps/grade-archive/src/client/hooks/useApiQuery.ts) |
| 账号与首页 | 「账号与密码」默认收起，登录错误可直达对应服务。首页模块可单独开关，全部关闭时保留设置入口 | [账号设置](../apps/grade-archive/src/client/components/AccountSettings.tsx)、[首页布局](../apps/grade-archive/src/client/hooks/useHomeLayout.ts) |
| 反馈与提醒 | 操作结果交给 `useToast`，持续任务用 `ProgressNotice`。空间不足时收进「…」。课程和考试提醒由本机服务发送 | [通知位置](../apps/grade-archive/src/client/components/ui/NoticeAllocator.ts)、[系统提醒](../apps/grade-archive/backend/src/reminders) |

## 首次使用

首次从首页进入时，连接教务或选择「稍后设置」后，应用会演示常用操作。每步高亮一个控件或一组相关控件，卡片标出所在页面，用一句话说明怎么操作。已有账号、已有首页数据或直接进入其他页面时，不主动打断用户。

![邮箱模式切换和选择在学课程的示例截图](screenshots/guide.png)

| 功能 | 高亮位置 | 操作 |
| --- | --- | --- |
| 账号设置 | 设置中的「账号与密码」、MY 门户表单 | 展开账号栏，在所需服务下输入账号和密码，点「保存」 |
| 校外访问 | 网络页的「校外自动使用 WebVPN」 | 打开开关，按学校提示登录 |
| 邮箱 | 「邮件」「会话」切换按钮 | 从收件箱切到按联系人查看往来 |
| 学习通资料 | 「选择在学课程」、内容范围、查询与下载、课程名 | 选课并保存，选资料类型，先查清单再批量下载，或展开单门课选文件 |
| 反馈 | 设置页底部的「我要许愿」 | 反馈问题或提出功能建议 |

[功能步骤](../apps/grade-archive/src/client/components/UsageGuide.tsx)指向只读的[示例页面](../apps/grade-archive/src/client/runtime.ts)。页面复用实际控件，使用虚构数据。用户原来的页面保留在后台，输入内容、邮箱视图和网络设置都不变。示例只展开表单和滚动内容，不登录、不发信，也不启动下载或切换网络。

[引导控件](../apps/grade-archive/src/client/components/ui/SpotlightTour.tsx)虚化目标周围的内容，用虚线箭头指向操作位置。示例加载或窗口缩放后[重新定位](../apps/grade-archive/src/client/components/ui/tour-position.ts)。左右方向键切换步骤，点「跳过」、按 Esc 或完成最后一步即可退出。示例未加载时也可以退出。

[首次设置](../apps/grade-archive/src/client/components/FirstRun.tsx)只在新用户首次进入时触发引导。退出后浏览器记住 `bjut:guide-seen`。在「设置」标题旁点「重看使用引导」可以随时重看。访问 `/example/?guide=1` 可直接预览，普通 `/example/` 仍打开示例首页。

[引导测试](../apps/grade-archive/tests/e2e/guide.spec.ts)在 Chromium、Firefox 和 WebKit 中检查高亮框与控件对齐、说明卡不遮挡目标、关闭后恢复焦点，并核对示例与用户数据的隔离。

## 邮件会话

气泡只放本次正文和附件。将可用的「历史引用」「邮件详情」「回复」放在气泡下方同一行。单击「回复」以该封来信为准。只隐藏能确认为发件地址的末尾独立一行，保留正文内的地址。

![会话气泡下的三个操作与回复窗口中的分层引用](screenshots/mail-actions.png)

[回复窗口](../apps/grade-archive/src/client/mail/QuoteHistory.tsx)把历史引用放在正文下方。标题只保留文字和方向箭头，引用用不同颜色的竖线嵌套，深层逐步收窄缩进。折叠只改变预览，是否发送由「随信发送」决定。验收时分别检查[界面和提交内容](../apps/grade-archive/tests/e2e/mail-conversations.spec.ts)。
