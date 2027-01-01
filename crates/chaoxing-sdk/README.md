# chaoxing-sdk

独立的学习通 Rust 客户端，提供登录、课程、章节、资料树、作业与考试列表、文件信息和流式下载。调用方只需提供学习通账号。库内没有学校课表、学期、下载目录或数据库配置。

## 列出课程并查看章节

假设仓库目录 `bjut` 与调用项目同级，在调用项目的 `Cargo.toml` 中添加本地路径依赖。

```toml
[dependencies]
chaoxing-sdk = { path = "../bjut/crates/chaoxing-sdk" }
tokio = { version = "1", features = ["macros", "rt-multi-thread"] }
```

以下函数只读取第一门课的目录。没有课程时返回空列表。

```rust
use chaoxing_sdk::{ChaoxingClient, Result, Section};

pub async fn chapters(user: &str, password: &str) -> Result<Vec<Section>> {
    let session = ChaoxingClient::new().login(user, password).await?;
    let courses = session.courses().await?;
    match courses.first() {
        Some(course) => session.chapters(course).await,
        None => Ok(Vec::new()),
    }
}
```

在仓库根目录运行[完整示例](examples/courses.rs)。启用 `test-support` 时，示例使用内存响应读取课程、章节正文、子目录和文件内容。去掉该特性后会提示输入真实学习通凭据，只查询课程列表。

```bash
cargo run --locked -p chaoxing-sdk --example courses --features test-support
cargo run --locked -p chaoxing-sdk --example courses
```

## 读取内容

| 需求 | 已登录 `Session` 上的方法 |
| --- | --- |
| 只读章节目录 | `chapters(course)` 返回标题路径、开放状态和可读章节编号。标题分组和未开放章节没有可读编号。 |
| 阅读一节 | `read_section(course, id)` 重新核对该节是否属于当前课程且已开放。 |
| 浏览资料树 | `materials(course)` 返回根目录。通过 `folders` 和 `files` 访问子目录和文件。同名目录按编号区分，`unavailable` 保留不可下载的条目。 |
| 获取整套内容 | `catalog(course, kind)` 收集各页条目和正文。`ContentKind` 可选 `Materials`、`Chapters` 或 `Homework`。 |
| 处理大目录 | `scan(course, kind, &mut sink)` 调用 `ScanSink` 分页交付，等接收方处理完当前页再继续。 |
| 查询作业或考试 | `tasks(TaskKind::Work, &courses)` 或 `tasks(TaskKind::Exam, &courses)`。临时跳转链接需通过返回对象单独获取。 |
| 下载 | `download(file)` 在一次请求中提供 `info()` 和 `next_chunk()`。文件名由远端提供，落盘前需由调用方检查路径。 |

### 读取并校验文件流

```rust
use chaoxing_sdk::{File, Result, Session};

pub async fn receive(session: &Session, file: &File) -> Result<u64> {
    let mut stream = session.download(file).await?;
    let _metadata = stream.info();
    while let Some(chunk) = stream.next_chunk().await? {
        // 替换为自己的接收端。此处仅消费字节，不创建文件。
        drop(chunk);
    }
    Ok(stream.bytes_received())
}
```

`info().size` 为 `None` 时，服务器没有提供可用于校验的解码后总长度。读到 `Ok(None)` 才算完成。空响应、意外的部分响应、流中断或长度不符都会返回错误。丢弃流会停止读取。写入文件时，应在成功读完后再将临时文件移到最终位置。

每次登录分配独立的会话。课程和文件只能在原会话或其克隆上使用。序列化的目录不含签名链接、会话凭据或提取的正文，重新登录后需重新查询。下载跳转逐次检查目标，独立的 CDN 客户端不携带登录 Cookie。遇到 `ErrorKind::NeedsInteraction` 时，请先在学习通官方页面完成验证。

调用方可用 `RequestPolicy` 管理页面请求的暂停与取消。目录选择、并发调度、文件去重、重试计划和进度持久化由调用方处理。其他学校的认证入口与页面版本仍需分别验证。使用范围见[项目许可](../../LICENSE)。
