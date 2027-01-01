use super::{contacts, invalid, item, page_start, report};
use crate::{App, Error, Result, accounts::Service, error::Input};
use axum::{
    extract::State,
    http::header,
    response::{IntoResponse, Response},
};

fn file_response(name: &str, bytes: Vec<u8>) -> Response {
    let encoded = url::form_urlencoded::byte_serialize(name.as_bytes())
        .collect::<String>()
        .replace('+', "%20");
    let disposition =
        format!("attachment; filename=\"attachment.bin\"; filename*=UTF-8''{encoded}");
    (
        [
            (header::CONTENT_TYPE, "application/octet-stream"),
            (header::CACHE_CONTROL, "private, no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::CONTENT_DISPOSITION, disposition.as_str()),
        ],
        bytes,
    )
        .into_response()
}

pub(super) async fn download(State(s): State<App>, Input(v): Input) -> Result<Response> {
    let mailbox = item(&v, "mailboxId", 128)?;
    let mid = item(&v, "messageId", 256)?;
    let scope = item(&v, "scope", 64)?;
    let file = item(&v, "attachmentId", 64)?;
    if [scope, file]
        .iter()
        .any(|id| id.len() != 64 || !id.bytes().all(|c| c.is_ascii_hexdigit()))
        || v.as_object().is_none_or(|o| {
            o.keys().any(|k| {
                !matches!(
                    k.as_str(),
                    "mailboxId" | "messageId" | "attachmentId" | "scope" | "folder" | "start"
                )
            })
        })
    {
        return Err(invalid());
    }
    let sent = match v.get("folder") {
        None => false,
        Some(value) if value == "sent" => true,
        _ => return Err(invalid()),
    };
    let start = v.get("start").map(page_start).transpose()?.unwrap_or(0);
    let a = s.campus.account(&s, Service::My)?;
    let portal = a.portal(&s).await.map_err(report)?;
    let mailbox = portal.mail(mailbox).await.map_err(|e| report(e.into()))?;
    let address = &mailbox.info().address;
    if contacts::owner(&a.name, address) != scope {
        return Err(Error::invalid("邮箱已变化，请刷新邮箱后重新下载。"));
    }
    a.check(&s)?;
    let page = if sent {
        mailbox.sent(start).await
    } else {
        mailbox.inbox(start).await
    }
    .map_err(|e| report(e.into()))?;
    a.check(&s)?;
    let bjut_sdk::my::mail::Attachment { name, data } =
        mailbox.download_attachment(&page, mid, file).await?;
    a.check(&s)?;
    Ok(file_response(&name, data))
}

#[cfg(test)]
mod tests;
