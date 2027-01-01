//! A preview is local. Only --confirm can reach prepare() or send().
use super::{Failure, Identity, MySession, Result, Value, invalid, json};
use bjut_sdk::my::mail::{Attachment, Draft, valid_address};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, IsTerminal, Read, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;
use zeroize::Zeroizing;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Input {
    request_id: Option<String>,
    sender: Option<String>,
    to: Vec<String>,
    #[serde(default)]
    cc: Vec<String>,
    #[serde(default)]
    bcc: Vec<String>,
    subject: String,
    #[serde(default)]
    text: String,
    #[serde(default)]
    attachments: Vec<PathBuf>,
}

pub(super) struct Submission {
    id: Option<Uuid>,
    sender: Option<String>,
    draft: Draft,
}

fn read_file(path: &Path) -> Result<File> {
    let failed = || invalid("无法打开邮件或附件，请检查文件路径和读取权限");
    if !path.is_file() {
        return Err(failed());
    }
    let file = File::open(path).map_err(|_| failed())?;
    if !file.metadata().map_err(|_| failed())?.is_file() {
        return Err(failed());
    }
    Ok(file)
}

impl Submission {
    pub(super) fn read(path: Option<&Path>, credentials_stdin: bool) -> Result<Self> {
        if let Some(path) = path {
            return Self::parse(read_file(path)?);
        }
        if credentials_stdin || io::stdin().is_terminal() {
            return Err(invalid(
                "请用 --draft 指定 JSON 文件，或单独通过标准输入传入邮件 JSON",
            ));
        }
        Self::parse(io::stdin().lock())
    }

    fn parse(input: impl Read) -> Result<Self> {
        const LIMIT: usize = 1024 * 1024;
        let mut raw = Zeroizing::new(Vec::new());
        input
            .take(LIMIT as u64 + 1)
            .read_to_end(&mut raw)
            .map_err(|_| invalid("无法读取邮件 JSON"))?;
        if raw.len() > LIMIT {
            return Err(invalid("邮件 JSON 不能超过 1 MiB"));
        }
        let data: Input = serde_json::from_slice(&raw)
            .map_err(|_| invalid("邮件 JSON 无效，请检查字段名和收件人数组"))?;
        let id = data
            .request_id
            .as_deref()
            .map(|s| {
                Uuid::parse_str(s)
                    .ok()
                    .filter(|v| !v.is_nil())
                    .ok_or_else(|| invalid("requestId 应为非空 UUID"))
            })
            .transpose()?;
        if data.sender.as_deref().is_some_and(|s| !valid_address(s)) {
            return Err(invalid("发件地址无效"));
        }
        if data.attachments.len() > 10 {
            return Err(invalid("一次最多添加 10 个附件"));
        }
        let mut remaining = 10 * 1024 * 1024_usize;
        let mut files = Vec::new();
        for path in data.attachments {
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or_else(|| invalid("附件名称无效"))?
                .to_string();
            let mut bytes = Vec::new();
            read_file(&path)?
                .take(remaining as u64 + 1)
                .read_to_end(&mut bytes)
                .map_err(|_| invalid("附件无法读取"))?;
            remaining = remaining
                .checked_sub(bytes.len())
                .ok_or_else(|| invalid("附件总大小不能超过 10 MiB"))?;
            files.push(Attachment { name, data: bytes });
        }
        // Placeholders permit local SDK validation without logging in. They
        // are always replaced with the verified binding before submission.
        let draft = Draft {
            mailbox_id: "preview".into(),
            sender: "preview@example.invalid".into(),
            to: data.to,
            cc: data.cc,
            bcc: data.bcc,
            subject: data.subject,
            text: data.text,
            attachments: files,
            ..Draft::default()
        };
        draft.validate()?;
        Ok(Self {
            id,
            sender: data.sender,
            draft,
        })
    }

    pub(super) fn check_id(&self) -> Result<Uuid> {
        self.id
            .ok_or_else(|| invalid("确认发信需要 requestId，请为本次发送生成一个 UUID"))
    }

    pub(super) fn preview(&self) -> Value {
        json!({"preview":true,"sent":false,
            "recipients":self.draft.to.len()+self.draft.cc.len()+self.draft.bcc.len(),
            "attachments":self.draft.attachments.len(),
            "attachmentBytes":self.draft.attachments.iter().map(|a|a.data.len()).sum::<usize>()})
    }

    pub(super) async fn deliver(self, my: &MySession, user: &Identity) -> Result<Value> {
        let dir = std::env::home_dir()
            .ok_or_else(storage)?
            .join(".bjut")
            .join("mail-receipts");
        self.deliver_in(my, user, &dir).await
    }

    async fn deliver_in(mut self, my: &MySession, user: &Identity, dir: &Path) -> Result<Value> {
        let id = self.check_id()?;
        user.check_current()?;
        let mut boxes = my.mailboxes().await?;
        if let Some(address) = &self.sender {
            boxes.retain(|b| b.address.eq_ignore_ascii_case(address));
        }
        let [selected] = boxes.as_slice() else {
            return Err(invalid(
                "未找到唯一的发件邮箱，请在 JSON 中用 sender 指定已绑定的发件地址",
            ));
        };
        self.draft.mailbox_id = selected.id.clone();
        self.draft.sender = selected.address.clone();
        self.draft.validate()?;
        let receipt = Receipt::new(dir, id, &user.username, &self.draft)?;
        let repeated = || json!({"sent":true,"alreadySent":true});
        if receipt.sent()? {
            return Ok(repeated());
        }
        let mailbox = my.mail(&selected.id).await?;
        user.check_current()?;
        let request = mailbox.prepare(self.draft).await?;
        user.check_current()?;
        if !receipt.reserve()? {
            return if receipt.sent()? {
                Ok(repeated())
            } else {
                Err(uncertain())
            };
        }
        // The account may have changed while attachments were being uploaded.
        if let Err(e) = user.check_current() {
            let _ = receipt.write("cancelled", false);
            return Err(e);
        }
        match request.send().await {
            Ok(_) => {
                // Success remains success when persisting the receipt fails.
                let saved = receipt.write("sent", false).is_ok();
                Ok(json!({"sent":true,"alreadySent":false,"receiptSaved":saved}))
            }
            Err(e) if e.code == "MAIL_REJECTED" => {
                let _ = receipt.write("rejected", false);
                Err(e.into())
            }
            Err(e) => Err(e.into()),
        }
    }
}

fn storage() -> Failure {
    Failure::new(
        6,
        "MAIL_RECEIPT_ERROR",
        "无法安全记录发信请求，本次未继续发送。请先核对已发送。",
    )
}

fn uncertain() -> Failure {
    Failure::new(
        6,
        "MAIL_UNCERTAIN",
        "此请求的发送结果尚未确认，请先核对已发送，勿重复发送",
    )
}

// No address, request ID, attachment name or content is written to disk.
// The reservation is atomic across independent agent and CLI processes.
struct Receipt {
    path: PathBuf,
    fingerprint: String,
}
impl Receipt {
    fn new(dir: &Path, id: Uuid, owner: &str, d: &Draft) -> Result<Self> {
        let path = dir.join(hex::encode(Sha256::digest(id.as_bytes())));
        let files = d
            .attachments
            .iter()
            .map(|file| (&file.name, hex::encode(Sha256::digest(&file.data))))
            .collect::<Vec<_>>();
        let mut hash = Sha256::new();
        serde_json::to_writer(
            &mut hash,
            &(
                owner, &d.sender, &d.to, &d.cc, &d.bcc, &d.subject, &d.text, files,
            ),
        )
        .map_err(|_| storage())?;
        Ok(Self {
            path,
            fingerprint: hex::encode(hash.finalize()),
        })
    }

    fn sent(&self) -> Result<bool> {
        let value = match fs::read_to_string(&self.path) {
            Ok(text) => text,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
            Err(_) => return Err(storage()),
        };
        let (fp, state) = value.split_once(' ').ok_or_else(uncertain)?;
        if fp != self.fingerprint {
            return Err(invalid("此 requestId 已用于其他账号或邮件，请先核对已发送"));
        }
        match state {
            "sent" => Ok(true),
            "rejected" | "cancelled" => {
                Err(invalid("上次请求已取消或未被接受，请核对后再发起新请求"))
            }
            _ => Err(uncertain()),
        }
    }

    fn reserve(&self) -> Result<bool> {
        let dir = self.path.parent().ok_or_else(storage)?;
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.recursive(true).create(dir).map_err(|_| storage())?;
        self.write("pending", true)
    }

    fn write(&self, state: &str, new: bool) -> Result<bool> {
        let mut file = tempfile::NamedTempFile::new_in(self.path.parent().ok_or_else(storage)?)
            .map_err(|_| storage())?;
        write!(file, "{} {state}", self.fingerprint).map_err(|_| storage())?;
        file.as_file().sync_all().map_err(|_| storage())?;
        let saved = if new {
            file.persist_noclobber(&self.path)
        } else {
            file.persist(&self.path)
        };
        match saved {
            Ok(_) => Ok(true),
            Err(e) if new && e.error.kind() == io::ErrorKind::AlreadyExists => Ok(false),
            _ => Err(storage()),
        }
    }
}

#[cfg(test)]
mod tests;
