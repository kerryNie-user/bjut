//! EDU mailbox commands use MY directly. The desktop HTTP server is never involved.
mod send;

use super::{BjutClient, Cli, Failure, Identity, Result, Service, Value, json, partial_code};
use bjut_sdk::my::{
    MySession,
    mail::{Mailbox, Page},
};
use clap::{Args, Subcommand};
use std::{
    io::Write,
    path::{Path, PathBuf},
};

#[derive(Subcommand)]
pub(super) enum Mail {
    /// 省略邮箱编号时列出所有收件箱首页
    Inbox {
        #[arg(long)]
        mailbox: Option<String>,
        #[arg(long, requires = "mailbox", value_parser = mail_offset)]
        start: Option<u32>,
    },
    /// 查询已发送，多个邮箱时指定邮箱编号
    Sent {
        #[arg(long)]
        mailbox: Option<String>,
        #[arg(long, default_value = "0", value_parser = mail_offset)]
        start: u32,
    },
    /// 只列出附件，不下载正文、不更改已读状态
    Attachments(Location),
    /// 将一个附件保存为指定文件，已有文件不会被覆盖
    Download {
        #[command(flatten)]
        location: Location,
        #[arg(long)]
        attachment: String,
        #[arg(long)]
        output: PathBuf,
    },
    /// 从标准输入或 --draft 读取 JSON。默认仅本机校验，不联网
    #[command(
        after_help = "JSON 字段为 to（地址数组）、subject、text，可选 cc、bcc、sender 和 attachments（本地文件路径数组）。实际发送还需 requestId（每次新发信一个 UUID）和 --confirm。自动化调用显式指定 --desktop。若结果未知，请先核对已发送，不要换编号重发。"
    )]
    Send {
        /// UTF-8 JSON 文件路径。省略时从管道读取
        #[arg(long)]
        draft: Option<PathBuf>,
        /// 确认发送已获授权的邮件
        #[arg(long)]
        confirm: bool,
    },
}

#[derive(Args)]
pub(super) struct Location {
    #[arg(long)]
    mailbox: Option<String>,
    #[arg(long)]
    message: String,
    #[arg(long, default_value = "0", value_parser = mail_offset)]
    start: u32,
    /// 在已发送文件夹查找
    #[arg(long)]
    sent: bool,
}

fn mail_offset(input: &str) -> std::result::Result<u32, String> {
    input
        .parse::<u32>()
        .ok()
        .filter(|&n| n == 0 || bjut_sdk::my::mail::valid_offset(n))
        .ok_or_else(|| "无效的邮箱起始位置".into())
}

fn invalid(message: &str) -> Failure {
    Failure::new(2, "INVALID_INPUT", message)
}

async fn choose(my: &MySession, mailbox: Option<&str>) -> Result<Mailbox> {
    match mailbox {
        Some(id) => Ok(my.mail(id).await?),
        None => {
            let boxes = my.mailboxes().await?;
            let [one] = boxes.as_slice() else {
                return Err(invalid(
                    "请用 mail inbox --json 查看邮箱编号，并通过 --mailbox 指定邮箱",
                ));
            };
            let current = my.mail(&one.id).await?;
            if !current.info().address.eq_ignore_ascii_case(&one.address) {
                return Err(invalid("邮箱已变化，请重新选择"));
            }
            Ok(current)
        }
    }
}

impl Location {
    async fn locate(&self, my: &MySession) -> Result<(Mailbox, Page)> {
        let mailbox = choose(my, self.mailbox.as_deref()).await?;
        let page = if self.sent {
            mailbox.sent(self.start).await?
        } else {
            mailbox.inbox(self.start).await?
        };
        Ok((mailbox, page))
    }
}

async fn inbox(my: &MySession, mailbox: Option<&str>, start: u32) -> Result<Value> {
    if let Some(id) = mailbox {
        let page = my.mail(id).await?.inbox(start).await?;
        return Ok(json!(page));
    }
    let mut boxes = Vec::new();
    let mut incomplete = false;
    for item in my.inbox().await? {
        match item.inbox {
            Ok(page) => boxes.push(json!({"mailbox":item.info,"inbox":page})),
            Err(error) => {
                incomplete = true;
                boxes.push(json!({"mailbox":item.info,"inbox":null,"error":partial_code(error)?}));
            }
        }
    }
    let data = json!({"mailboxes":boxes});
    if incomplete {
        return Err(Failure::incomplete(
            "部分邮箱未能读取，请单独刷新失败的邮箱",
            data,
        ));
    }
    Ok(data)
}

fn save_file(path: &Path, bytes: &[u8]) -> Result<()> {
    let dir = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let error = || {
        Failure::new(
            6,
            "SAVE_FAILED",
            "无法保存附件，请检查目录权限并使用不存在的文件名",
        )
    };
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|_| error())?;
    temp.write_all(bytes).map_err(|_| error())?;
    temp.as_file().sync_all().map_err(|_| error())?;
    temp.persist_noclobber(path).map_err(|_| error())?;
    Ok(())
}

pub(super) async fn execute(
    command: &Mail,
    cli: &Cli,
    identity: impl AsyncFn(Service) -> Result<Identity>,
    campus: impl Fn(Option<&Identity>) -> Result<BjutClient>,
) -> Result<Value> {
    if let Mail::Send { draft, confirm } = command {
        let message = send::Submission::read(draft.as_deref(), cli.credentials_stdin)?;
        if !confirm {
            return Ok(message.preview());
        }
        message.check_id()?;
        let user = identity(Service::My).await?;
        let session = campus(Some(&user))?.my().login(user.credentials()).await?;
        return Box::pin(message.deliver(&session, &user)).await;
    }
    let user = identity(Service::My).await?;
    let session = campus(Some(&user))?.my().login(user.credentials()).await?;
    let result = match command {
        Mail::Inbox { mailbox, start } => {
            inbox(&session, mailbox.as_deref(), start.unwrap_or(0)).await
        }
        Mail::Sent { mailbox, start } => {
            let page = choose(&session, mailbox.as_deref())
                .await?
                .sent(*start)
                .await?;
            Ok(json!(page))
        }
        Mail::Attachments(location) => {
            let (mailbox, page) = location.locate(&session).await?;
            let files = mailbox.attachments(&page, &location.message).await?;
            Ok(json!({"attachments":files}))
        }
        Mail::Download {
            location,
            attachment,
            output,
        } => {
            let (mailbox, page) = location.locate(&session).await?;
            user.check_current()?;
            let file = mailbox
                .download_attachment(&page, &location.message, attachment)
                .await?;
            user.check_current()?;
            save_file(output, &file.data)?;
            return Ok(json!({"downloaded":true,"bytes":file.data.len()}));
        }
        Mail::Send { .. } => unreachable!(),
    };
    user.check_current()?;
    result
}

#[cfg(test)]
#[test]
fn attachment_save_never_overwrites_an_existing_file() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("homework.pdf");
    save_file(&path, &[0, 255, 42]).unwrap();
    assert!(save_file(&path, &[1, 2, 3]).is_err());
    assert_eq!(std::fs::read(path).unwrap(), [0, 255, 42]);
}
