use crate::{Error, Result};
use std::collections::HashSet;

#[derive(Default)]
pub struct Draft {
    pub mailbox_id: String,
    pub sender: String,
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub bcc: Vec<String>,
    pub subject: String,
    pub text: String,
    pub reply_to_id: Option<String>,
    pub reply_start: Option<u32>,
    pub attachments: Vec<Attachment>,
}

pub struct Attachment {
    pub name: String,
    pub data: Vec<u8>,
}

fn safe(value: &str, max: usize) -> bool {
    !value.trim().is_empty() && value.len() <= max && !value.chars().any(char::is_control)
}

// Only bare addresses are sent. Display names come from received headers
// and are never interpolated into outbound recipient fields.
pub fn address(value: &str) -> bool {
    let Some((name, domain)) = value.split_once('@') else {
        return false;
    };
    value.len() <= 254
        && !name.is_empty()
        && name.len() <= 64
        && !name.starts_with('.')
        && !name.ends_with('.')
        && !name.contains("..")
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".!#$%&'*+-/=?^_`{|}~".contains(&b))
        && domain.contains('.')
        && domain.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

impl Draft {
    pub fn validate(&self) -> Result<()> {
        if !safe(&self.mailbox_id, 128)
            || !address(&self.sender)
            || self.reply_to_id.as_ref().is_some_and(|id| !safe(id, 256))
            || self
                .reply_start
                .is_some_and(|start| self.reply_to_id.is_none() || !super::valid_offset(start))
        {
            return Err(Error::invalid("请重新打开邮箱再发送"));
        }
        if self.to.is_empty() {
            return Err(Error::invalid("请填写收件人"));
        }
        let mut seen = HashSet::new();
        for target in self.to.iter().chain(&self.cc).chain(&self.bcc) {
            if !address(target) {
                return Err(Error::invalid("请检查收件地址"));
            }
            if !seen.insert(target.to_ascii_lowercase()) {
                return Err(Error::invalid("收件地址重复"));
            }
        }
        if seen.len() > 50 {
            return Err(Error::invalid("一次最多发送给 50 个地址"));
        }
        if self.subject.chars().count() > 200 || self.subject.chars().any(char::is_control) {
            return Err(Error::invalid("请检查邮件主题，最多 200 字"));
        }
        if self.text.len() > super::history::MAX_BYTES || self.text.contains('\0') {
            return Err(Error::invalid("正文过长或含有无效字符"));
        }
        if self.text.trim().is_empty() && self.attachments.is_empty() {
            return Err(Error::invalid("请填写正文或添加附件"));
        }
        validate_files(&self.attachments)
    }
}

pub fn validate_files(files: &[Attachment]) -> Result<()> {
    if files.len() > 10 {
        return Err(Error::invalid("一次最多添加 10 个附件"));
    }
    let mut remaining = 10 * 1024 * 1024;
    for f in files {
        if !safe(&f.name, 240)
            || f.name.contains(['/', '\\', '"'])
            || matches!(f.name.as_str(), "." | "..")
        {
            return Err(Error::invalid("请检查附件名称"));
        }
        let bytes = &f.data;
        if bytes.is_empty() {
            return Err(Error::invalid("不能发送空文件"));
        }
        if bytes.len() > remaining {
            return Err(Error::invalid("附件总大小不能超过 10 MB"));
        }
        remaining -= bytes.len();
    }
    Ok(())
}
