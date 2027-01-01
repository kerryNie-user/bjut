//! Coremail uses a short-lived binding from MY. Session-bearing URLs stay inside
//! the mailbox. Browser handoff is an explicit, consuming operation.
mod draft;
mod history;
mod message;
mod outgoing;

pub use draft::{Attachment, Draft, address as valid_address, validate_files};
pub use history::ReplyQuote;
pub use message::attachments::{AttachmentInfo, MAX_DOWNLOAD_BYTES};
pub use message::valid_offset;
pub use outgoing::PreparedMail;
pub const PAGE_SIZE: u32 = message::PAGE_SIZE;
use crate::{Error, Result, transport::Channel};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use url::Url;

#[derive(Clone, Serialize)]
pub struct MailboxInfo {
    pub id: String,
    pub address: String,
    pub unread: usize,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: String,
    pub from: String,
    pub subject: String,
    pub received_at: String,
    pub unread: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_start: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(flatten)]
    pub recipients: Recipients,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recipients {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub to: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cc: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reply_to: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub text: String,
    #[serde(flatten)]
    pub recipients: Recipients,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_synced: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attachment_count: Option<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<AttachmentInfo>,
}

#[derive(Serialize)]
pub struct Page {
    pub total: usize,
    messages: Vec<Summary>,
    #[serde(skip)]
    binding: Arc<()>,
    #[serde(skip)]
    sent: bool,
}
impl Page {
    pub fn messages(&self) -> &[Summary] {
        &self.messages
    }
    fn unread(&self, id: &str) -> Result<bool> {
        self.messages
            .iter()
            .find(|m| m.id == id)
            .map(|m| m.unread)
            .ok_or_else(|| Error::invalid("邮件列表已变化，请刷新邮箱后重试。"))
    }
}

pub struct Mailbox {
    info: MailboxInfo,
    link: Url,
    client: Channel,
    binding: Arc<()>,
}
impl Mailbox {
    pub(super) fn from_binding(info: MailboxInfo, link: Url, client: Channel) -> Self {
        Self {
            info,
            link,
            client,
            binding: Arc::new(()),
        }
    }
    #[cfg(feature = "test-support")]
    pub fn loopback(link: Url) -> Result<Self> {
        if link.host_str() != Some("127.0.0.1") || link.scheme() != "http" || link.port().is_none()
        {
            return Err(Error::invalid("仅支持本机测试服务"));
        }
        let client = crate::transport::client(6)?.no_proxy().build()?.into();
        Ok(Self::from_binding(
            MailboxInfo {
                id: "box".into(),
                address: "sender@test.invalid".into(),
                unread: 0,
            },
            link,
            client,
        ))
    }

    pub fn info(&self) -> &MailboxInfo {
        &self.info
    }

    /// The returned URL contains a session identifier. Never log or persist it.
    pub fn into_browser_url(self) -> Result<Url> {
        self.client.public_link(self.link)
    }

    async fn page(&self, sent: bool, start: u32) -> Result<Page> {
        if start != 0 && !valid_offset(start) {
            return Err(Error::invalid("邮件页码无效"));
        }
        let mut data = message::folder(&self.link, &self.client, sent, start).await?;
        Ok(Page {
            total: crate::transport::number(&data["total"])?,
            messages: serde_json::from_value(data["messages"].take())?,
            binding: self.binding.clone(),
            sent,
        })
    }
    pub async fn inbox(&self, start: u32) -> Result<Page> {
        self.page(false, start).await
    }
    pub async fn sent(&self, start: u32) -> Result<Page> {
        self.page(true, start).await
    }

    fn check_message(&self, page: &Page, id: &str) -> Result<bool> {
        if !Arc::ptr_eq(&page.binding, &self.binding) {
            return Err(Error::invalid("邮件列表所属邮箱不一致"));
        }
        page.unread(id)
    }

    /// List normal attachments without fetching the body, inline images or
    /// attachment data. No read receipt is sent.
    pub async fn attachments(&self, page: &Page, id: &str) -> Result<Vec<AttachmentInfo>> {
        self.check_message(page, id)?;
        Ok(message::attachments::list(&self.client, &self.link, id)
            .await?
            .into_iter()
            .map(|(_, file)| file)
            .collect())
    }

    /// Fetch a listed MIME part as bytes, without changing read status or
    /// writing to disk. Use the opaque ID from Message::attachments.
    pub async fn download_attachment(
        &self,
        page: &Page,
        id: &str,
        attachment_id: &str,
    ) -> Result<Attachment> {
        self.check_message(page, id)?;
        let (file, data) =
            message::attachments::download(&self.client, &self.link, id, attachment_id).await?;
        Ok(Attachment {
            name: file.name,
            data,
        })
    }

    /// Only messages in this mailbox's page can be read. Acknowledgement is
    /// opt-in and happens only after successfully reading the complete body.
    pub async fn read(&self, page: &Page, id: &str, mark_read: bool) -> Result<Message> {
        let unread = self.check_message(page, id)?;
        let data = message::read(
            &self.link,
            id,
            unread && mark_read && !page.sent,
            self.client.clone(),
        )
        .await?;
        Ok(serde_json::from_value(data)?)
    }
}
