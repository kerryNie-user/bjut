use crate::{Error, Result};
use base64::{Engine, engine::general_purpose::STANDARD};
use bjut_sdk::my::mail::{Attachment as File, Draft as Mail, ReplyQuote};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Draft {
    pub request_id: String,
    pub mailbox_id: String,
    pub sender: String,
    pub to: Vec<String>,
    #[serde(default)]
    pub cc: Vec<String>,
    #[serde(default)]
    pub bcc: Vec<String>,
    pub subject: String,
    pub text: String,
    #[serde(default)]
    history: Vec<ReplyQuote>,
    pub reply_to_id: Option<String>,
    pub reply_start: Option<u32>,
    #[serde(default)]
    attachments: Vec<Attachment>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Attachment {
    name: String,
    data: String,
}

impl Draft {
    pub(super) fn validate(&self) -> Result<()> {
        if self.request_id.len() != 32 || !self.request_id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(Error::invalid("请重新打开邮箱再发送"));
        }
        Ok(())
    }
    pub(super) fn into_mail(self) -> Result<(Mail, Vec<ReplyQuote>)> {
        self.validate()?;
        let attachments = self
            .attachments
            .into_iter()
            .map(|f| {
                let data = STANDARD
                    .decode(f.data)
                    .map_err(|_| Error::invalid("附件未能完整读取，请重新选择"))?;
                Ok(File { name: f.name, data })
            })
            .collect::<Result<Vec<_>>>()?;
        let d = Mail {
            mailbox_id: self.mailbox_id,
            sender: self.sender,
            to: self.to,
            cc: self.cc,
            bcc: self.bcc,
            subject: self.subject,
            text: self.text,
            reply_to_id: self.reply_to_id,
            reply_start: self.reply_start,
            attachments,
        };
        d.validate_with_history(&self.history)?;
        Ok((d, self.history))
    }
}
