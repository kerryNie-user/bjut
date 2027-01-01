//! Compose, upload, then explicitly deliver once. A failed network operation
//! after submission can never be safely inferred to mean rejection.
use super::{Draft, Mailbox, ReplyQuote, history};
use crate::{
    Error, Result, Value, json,
    transport::{Channel as Client, campus::MAIL},
};
use reqwest::{RequestBuilder, multipart};
use std::time::Duration;
use url::Url;

const SEND_PATH: &str = "/coremail/common/mbox/compose.jsp";
const XT_REPLY: &str = "/coremail/XT/jsp/compose.jsp";
const XT5_REPLY: &str = "/coremail/XT5/jsp/mail.jsp";

#[derive(Clone, Copy, Debug, PartialEq)]
enum Edition {
    Xt,
    Xt5,
}

impl Edition {
    // An MY binding points to main.jsp. Only use its same-session redirect
    // to select a known adapter. No credentials or message data follow it.
    fn from_redirect(link: &Url, location: &str) -> Result<Self> {
        let page = link.join(location).map_err(|_| prepare_error())?;
        if page.origin() != link.origin()
            || !page.username().is_empty()
            || page.password().is_some()
            || page.fragment().is_some()
            || !page.query_pairs().eq(link.query_pairs())
        {
            return Err(prepare_error());
        }
        match page.path() {
            "/coremail/XT/index.jsp" => Ok(Self::Xt),
            "/coremail/XT5/index.jsp" => Ok(Self::Xt5),
            _ => Err(prepare_error()),
        }
    }
}

struct Composer {
    client: Client,
    link: Url,
    edition: Edition,
}

fn prepare_error() -> Error {
    Error::new(502, "MAIL_PREPARE", "无法准备邮件，请刷新邮箱后重试")
}
fn provider_error(code: &str) -> Error {
    let msg = match code {
        "FA_NO_RECEIPT" | "FA_INVALID_ADDRESS" | "FA_INVALID_RECEIPT" => "请检查收件地址",
        "FA_SESSION_EXPIRED" | "FA_INVALID_SESSION" | "FA_SESSION_INVALID" => {
            "邮箱登录已过期，请刷新邮箱"
        }
        "FA_FILE_SIZE_EXCEEDED" | "FA_MAIL_TOO_LARGE" | "FA_ATTACH_SIZE_EXCEEDED" => {
            "邮件过大，请减小附件"
        }
        "FA_SEND_TOO_FREQUENT" | "FA_TOO_MANY_REQUESTS" => "发送频繁，请稍后再试",
        _ => "邮箱未接受这封邮件，请检查收件地址或进入邮箱查看",
    };
    Error::new(422, "MAIL_REJECTED", msg)
}

impl Composer {
    async fn open(client: Client, link: Url) -> Result<Self> {
        let response = client
            .send(client.get(link.clone()))
            .await
            .map_err(|_| prepare_error())?;
        if !response.status().is_redirection() {
            return Err(prepare_error());
        }
        let location = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|s| s.to_str().ok())
            .ok_or_else(prepare_error)?;
        let edition = Edition::from_redirect(&link, location)?;
        Ok(Self {
            client,
            link,
            edition,
        })
    }

    fn post(&self, path: &str) -> RequestBuilder {
        let mut url = self.link.clone();
        url.set_path(path);

        self.client
            .post(url)
            .header("origin", MAIL)
            .header("accept", "text/x-json")
            .header("referer", format!("{MAIL}/coremail/"))
    }
    async fn prepare(&self, builder: RequestBuilder) -> Result<Value> {
        let response = self
            .client
            .send(builder)
            .await
            .map_err(|_| prepare_error())?;
        if !response.status().is_success() {
            return Err(prepare_error());
        }
        let reply: Value = response.json().await.map_err(|_| prepare_error())?;
        match reply["code"].as_str() {
            Some("S_OK") => Ok(reply["var"].clone()),
            Some(code) => Err(provider_error(code)),
            _ => Err(prepare_error()),
        }
    }
    async fn begin(&self, reply: Option<&str>) -> Result<String> {
        let request = match (self.edition, reply) {
            (Edition::Xt, Some(mid)) => self
                .post(XT_REPLY)
                .form(&[("ctype", "reply"), ("mid", mid)]),
            (Edition::Xt5, Some(mid)) => self
                .post(XT5_REPLY)
                .query(&[("func", "getInitCompose")])
                .form(&[("mid", mid), ("ctype", "reply"), ("returnInfo", "true")]),
            (_, None) => self
                .post("/coremail/s/json")
                .query(&[("func", "mbox:compose")])
                .json(&json!({})),
        };
        let result = self.prepare(request).await?;
        result
            .as_str()
            .or_else(|| result["id"].as_str())
            .filter(|s| !s.is_empty() && s.len() <= 256 && !s.chars().any(char::is_control))
            .map(str::to_owned)
            .ok_or_else(prepare_error)
    }
    async fn upload(&self, id: &str, files: Vec<(String, Vec<u8>)>) -> Result<Vec<Value>> {
        let mut attachments = Vec::new();
        for (name, data) in files {
            let size = data.len();
            let part = multipart::Part::bytes(data)
                .file_name(name.clone())
                .mime_str("application/octet-stream")
                .map_err(|_| prepare_error())?;
            let raw = self
                .prepare(
                    self.post(match self.edition {
                        Edition::Xt => "/coremail/XT/jsp/upload.jsp",
                        Edition::Xt5 => "/coremail/XT5/jsp/upload.jsp",
                    })
                    .query(&[("func", "directData"), ("composeId", id)])
                    .timeout(Duration::from_secs(60))
                    .multipart(multipart::Form::new().part("file", part)),
                )
                .await?;
            let attachment = &raw["attachmentId"];
            if !(attachment.as_u64().is_some_and(|n| n > 0)
                || attachment
                    .as_str()
                    .is_some_and(|s| !s.is_empty() && s.len() < 256))
                || raw["size"].as_u64().is_some_and(|n| n != size as u64)
            {
                return Err(Error::new(
                    502,
                    "MAIL_ATTACHMENT",
                    "附件未能完整上传，请重新选择",
                ));
            }
            attachments.push(json!({"id":attachment,"name":name,"type":"upload","size":size}));
        }
        Ok(attachments)
    }
    fn delivery(
        &self,
        id: String,
        d: &Draft,
        files: Vec<Value>,
        html: Option<&str>,
    ) -> RequestBuilder {
        let attrs = json!({
            "to":d.to,"cc":d.cc,"bcc":d.bcc,"subject":d.subject.trim(),
            "content":html.unwrap_or(&d.text),"charset":"UTF-8","isHtml":html.is_some(),
            "saveSentCopy":true,"attachments":files,
        });
        let request = self.post(SEND_PATH).timeout(Duration::from_secs(45));
        let payload = json!({"id":id,"action":"deliver","returnInfo":true,"attrs":attrs});
        match self.edition {
            // Corresponds only to the explicit Send button, never a background job.
            Edition::Xt => request
                .query(&[("isUserConfirmed", "true")])
                .header(reqwest::header::CONTENT_TYPE, "text/x-json; charset=UTF-8")
                .json(&payload),
            Edition::Xt5 => request.query(&[("func", "mbox:compose")]).json(&payload),
        }
    }
}

fn uncertain() -> Error {
    Error::new(
        502,
        "MAIL_UNCERTAIN",
        "暂时无法确认是否发出，请先查看已发送",
    )
}

pub struct PreparedMail {
    client: Client,
    request: reqwest::Request,
}

impl Mailbox {
    pub async fn prepare(&self, draft: Draft) -> Result<PreparedMail> {
        self.prepare_with_history(draft, &[]).await
    }

    /// Prepare a reply with escaped, nested quotations. With no history,
    /// the original plain-text delivery path is used.
    pub async fn prepare_with_history(
        &self,
        mut draft: Draft,
        history: &[ReplyQuote],
    ) -> Result<PreparedMail> {
        draft.validate_with_history(history)?;
        let html = if history.is_empty() {
            None
        } else {
            Some(history::render(&draft.text, history)?)
        };
        if draft.mailbox_id != self.info.id
            || !self.info.address.eq_ignore_ascii_case(&draft.sender)
        {
            return Err(Error::invalid("发件账号已变化，请刷新邮箱后重新写信"));
        }
        if let Some(mid) = &draft.reply_to_id {
            let page = self.inbox(draft.reply_start.unwrap_or(0)).await?;
            page.unread(mid)?;
        }
        let composer = Composer::open(self.client.clone(), self.link.clone()).await?;
        let id = composer.begin(draft.reply_to_id.as_deref()).await?;
        let files = std::mem::take(&mut draft.attachments)
            .into_iter()
            .map(|f| (f.name, f.data))
            .collect();
        let attachments = composer.upload(&id, files).await?;
        let request = composer
            .delivery(id, &draft, attachments, html.as_deref())
            .build()
            .map_err(|_| prepare_error())?;
        Ok(PreparedMail {
            client: composer.client,
            request,
        })
    }
}

impl PreparedMail {
    /// Consuming this handle prevents accidental retries of the same delivery.
    pub async fn send(self) -> Result<Option<String>> {
        self.client.check_current()?;
        let request = self.request;
        let response = self
            .client
            .execute(request)
            .await
            .map_err(|_| uncertain())?;
        if !response.status().is_success() {
            return Err(uncertain());
        }
        let envelope: Value = response.json().await.map_err(|_| uncertain())?;
        match envelope["code"].as_str() {
            Some("S_OK")
                if [&envelope, &envelope["var"]].iter().all(|data| {
                    data["success"] != false
                        && data["confirm"] != true
                        && data["needConfirm"] != true
                }) =>
            {
                // Link a confirmed reply to its saved copy without guessing
                // from timestamps or forwarding any other server headers.
                let mid = [&envelope, &envelope["var"]]
                    .into_iter()
                    .filter_map(|item| item["savedSent"]["mid"].as_str())
                    .find(|id| {
                        !id.is_empty() && id.len() <= 256 && !id.chars().any(char::is_control)
                    });
                Ok(mid.map(str::to_owned))
            }
            Some(code) if code.starts_with("FA_") => Err(provider_error(code)),
            _ => Err(uncertain()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mailbox_edition_is_derived_from_trusted_session_redirect_only() {
        let u = Url::parse("https://mail.bjut.edu.cn/coremail/main.jsp?sid=test").unwrap();
        assert_eq!(
            Edition::from_redirect(&u, "XT/index.jsp?sid=test").unwrap(),
            Edition::Xt
        );
        assert_eq!(
            Edition::from_redirect(&u, "/coremail/XT5/index.jsp?sid=test").unwrap(),
            Edition::Xt5
        );
        for invalid in [
            "https://other.invalid/coremail/XT/index.jsp?sid=test",
            "XT/index.jsp?sid=other",
            "XT/index.jsp?sid=test&extra=1",
            "XT/jsp/mail.jsp?sid=test",
            "/login",
            "XT/index.jsp?sid=test#other",
        ] {
            assert!(Edition::from_redirect(&u, invalid).is_err());
        }
    }
}
