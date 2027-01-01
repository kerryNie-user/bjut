# 账号、缓存与任务

[设计规范](README.md) · [联网与认证](network.md) · [本地数据位置](../apps/grade-archive/README.md#本地数据)

## 账号边界

用户在「设置 → 账号与密码」分别维护教务、MY、校园网和学习通凭据。页面只回显配置状态和允许展示的账号。密码由本机服务交给系统凭据库。同步、文件下载或发信前，按业务读取对应账号。

| 对象 | 如何划分数据 | 切换和失败处理 |
| --- | --- | --- |
| 教务 | 按账号同步成绩、课表和考试。试算成绩与真实成绩分开保存 | 同一轮并发读请求共享[登录过程](../apps/grade-archive/backend/src/academic/login.rs)。凭据被拒、需要验证码或账号锁定时[暂停自动尝试](../apps/grade-archive/src/client/academic-sync-policy.ts) |
| MY 邮箱 | 联系人备注按 MY 账号和邮箱保存。已读正文、写信与会话草稿保留在当前邮箱页的内存里 | 切换视图保留草稿。离开邮箱或刷新会丢失未发送内容。换号后不沿用旧账号的响应 |
| 校园网 | 校园网、宿舍网和网络自助服务使用所选校园网账号 | [更换凭据](../apps/grade-archive/backend/src/accounts.rs)清除原来的认证失败状态。自助服务缺少余额时，仅在 MY 与校园网账号一致时补查 |
| 学习通 | 资料库隔离课程、查询范围、并发偏好与下载记录 | 请求必须匹配当前资料库。失效的课程或文件选择要重新加载，不能写入新账号的目录 |
| 示例 | [示例运行环境](../apps/grade-archive/src/client/runtime.ts)用内存存储及模拟响应 | 刷新后重建示例，正式账号的存储和接口保持隔离 |

[页面缓存](../apps/grade-archive/src/client/page-cache.ts)负责快速恢复显示，后台数据以当前账号、学期和请求的结果为准。手动刷新失败时保留可用的旧数据并提示失败。不得把上一个账号的结果当作占位内容。

## 同步与通知

- 全量查询课表时，仅跳过明确未开放的学期，保留此前的记录。显式查询未开放学期时返回 `TIMETABLE_NOT_OPEN`。权限、登录和解析错误各自报告。
- [变化检测](../apps/grade-archive/backend/src/changes.rs)在首次取得对应成绩、考试或课程资料时建立基线。后续变化合并通知，通知不展示实际分数。定时同步和本机课程提醒各自使用设置中的开关。
- [重复考试标记](../apps/grade-archive/src/client/hooks/useExamMarks.ts)按学习通资料库和学期保存在浏览器。标记后首页保留教务场次，考试页保留两条以便撤销。已打开的首页与其他标签页同步变化，刷新后仍能恢复。[考试测试](../apps/grade-archive/tests/e2e/exam-marks.spec.ts)覆盖标记与撤销。

## 邮件

[会话切换](../apps/grade-archive/src/client/mail/useMailFolders.ts)同时刷新收件箱和已发送列表。迟到的旧响应不得覆盖新列表。按联系人和去除回复前缀后的主题归组。浏览列表不标已读，打开主题后按[可见来信](../apps/grade-archive/src/client/mail/useVisibleMail.ts)读取正文。

| 操作 | 要保持的行为 | 检查位置 |
| --- | --- | --- |
| 回复 | 新正文与历史引用分开。规范化回复前缀，同一个发件人地址只显示一次。快捷回复只发送新正文 | [引用解析](../apps/grade-archive/src/client/mail/quotes.ts)、[交互规范](interface.md#邮件会话) |
| 发信 | 一次新发送使用独立请求标识。回执不明时先核对已发送，禁止自动重发。刷新时合并已确认的临时副本，不能吞掉两封内容相同的独立邮件 | [本地回执](../apps/grade-archive/backend/src/campus/outgoing/receipt.rs)、[会话归并](../apps/grade-archive/src/client/mail/conversations.ts) |
| 附件 | 每封最多上传 10 个附件，合计 10 MiB。普通收件附件逐个下载，单个上限 32 MiB。拒绝把错误页保存成附件 | [写信校验](../apps/grade-archive/src/client/mail/draft.ts)、[下载处理](../apps/grade-archive/backend/src/campus/attachments.rs) |

用[模拟邮件测试](../apps/grade-archive/tests/e2e/mail-conversations.spec.ts)核对迟到响应、去重、已读、下载和提交内容。测试只用虚构地址，收信端的最终显示还取决于对方的邮件客户端。

## 学习通

[任务计划](../apps/grade-archive/backend/src/learning/job.rs)在启动时确定课程集合和查询范围。自动并发数等于去重后选中的课程数，手动限制取上限与课程数的较小值。切换筛选项不改动在途任务。查询可并发，文件顺序下载。

[暂停](../apps/grade-archive/backend/src/learning/control.rs)先停止领取新工作，等在途请求结束再进入已暂停状态。暂停中、已暂停和取消中仍占用任务位置。取消收尾后才可开始下一次任务。服务重启后需重新发起任务，[文件存储](../apps/grade-archive/backend/src/learning/store.rs)保留已完成的文件，跳过校验通过的已有内容。
