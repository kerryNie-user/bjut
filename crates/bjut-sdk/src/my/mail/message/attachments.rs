//! Normal MIME parts only. Do not follow links supplied by the message,
//! fetch inline resources, or give a caller the provider's session URL.
use super::{Client, Error, MAIL, Result, Url, Value, api, json, post, string};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, time::Duration};

pub const MAX_DOWNLOAD_BYTES: usize = 32 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize)]
pub struct AttachmentInfo {
    /// Opaque reference for download_attachment, scoped to this message.
    pub id: String,
    pub name: String,
    /// The size reported by the mail service, if known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
}

fn filename(raw: &str, index: usize) -> String {
    let fallback = || format!("附件-{}.bin", index + 1);
    if raw.contains("://") || raw.contains(['?', '#']) {
        return fallback();
    }
    let name = raw.rsplit(['/', '\\']).next().unwrap_or_default();
    let clean = name.replace(
        |c: char| {
            c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '*' |
                '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')
        },
        "_",
    );
    let clean = clean.trim_matches(|c: char| c == '.' || c.is_whitespace());
    if clean.is_empty() || clean.len() > 220 {
        return fallback();
    }
    let stem = clean
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    if matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || (stem.starts_with("COM") || stem.starts_with("LPT"))
        && stem[3..].len() == 1
        && stem.as_bytes()[3].is_ascii_digit()
    {
        return format!("_{clean}");
    }
    clean.into()
}

fn part_id(raw: &Value) -> Option<String> {
    let id = string(&raw["id"]);
    (id.len() <= 64
        && id.split('.').all(|s| {
            !s.is_empty()
                && s.bytes().all(|b| b.is_ascii_digit())
                && s.parse::<u32>().is_ok_and(|n| n > 0)
        }))
    .then_some(id)
}

fn parts(mid: &str, message: &Value) -> Vec<(String, AttachmentInfo)> {
    let Some(files) = message["attachments"].as_array() else {
        return Vec::new();
    };
    let mut seen: HashSet<_> = ["text", "html"]
        .iter()
        .filter_map(|key| part_id(&message[key]))
        .collect();
    files
        .iter()
        .enumerate()
        .filter_map(|(i, file)| {
            let part = part_id(file)?;
            if !seen.insert(part.clone()) {
                return None;
            }
            let raw = ["filename", "fileName", "name", "displayName"]
                .into_iter()
                .filter_map(|k| file[k].as_str())
                .find(|s| !s.trim().is_empty())
                .unwrap_or("");
            let name = filename(raw, i);
            let size = ["size", "fileSize", "length", "contentLength"]
                .into_iter()
                .find_map(|k| string(&file[k]).parse::<u64>().ok());
            let id = crate::digest(json!([mid, part, name, size]).to_string());
            Some((part, AttachmentInfo { id, name, size }))
        })
        .collect()
}

pub(super) fn describe(mid: &str, message: &Value, info: &mut Value) {
    if let Some(files) = message["attachments"].as_array() {
        info["attachmentCount"] = files.len().into();
        let items = parts(mid, message)
            .into_iter()
            .map(|(_, file)| file)
            .collect::<Vec<_>>();
        if !items.is_empty() {
            info["attachments"] = json!(items);
        }
    }
}

fn unavailable() -> Error {
    Error::new(
        502,
        "MAIL_ATTACHMENT_UNAVAILABLE",
        "附件暂时无法下载，请重试或进入完整邮箱查看。",
    )
}

fn too_large() -> Error {
    Error::new(
        413,
        "MAIL_ATTACHMENT_TOO_LARGE",
        "附件超过 32 MiB，请在完整邮箱中下载。",
    )
}

pub(crate) async fn list(
    client: &Client,
    link: &Url,
    mid: &str,
) -> Result<Vec<(String, AttachmentInfo)>> {
    let meta = post(
        client,
        link,
        "mbox:readMessage",
        json!({"id":mid,"markRead":false}),
    )
    .await?;
    Ok(parts(mid, &meta["var"]))
}

async fn fetch(
    client: &Client,
    link: &Url,
    mid: &str,
    id: &str,
) -> Result<(AttachmentInfo, Vec<u8>)> {
    // Re-read the part list without acknowledging the message. Never treat
    // a user-supplied part number or URL as a download instruction.
    let (part, file) = list(client, link, mid)
        .await?
        .into_iter()
        .find(|(_, f)| f.id == id)
        .ok_or_else(|| Error::invalid("邮件附件已变化，请重新打开邮件。"))?;
    if file.size.is_some_and(|n| n > MAX_DOWNLOAD_BYTES as u64) {
        return Err(too_large());
    }
    let mut url = api(link, "mbox:getMessageData")?;
    url.query_pairs_mut()
        .append_pair("mid", mid)
        .append_pair("part", &part);
    let mut response = client
        .send(
            client
                .get(url)
                .header("referer", format!("{MAIL}/coremail/")),
        )
        .await?;
    if response.status().as_u16() != 200 {
        return Err(unavailable());
    }
    let headers = response.headers();
    let mime = headers
        .get("content-type")
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.split(';').next())
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let attached = headers
        .get("content-disposition")
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.split(';').next())
        .is_some_and(|s| s.trim().eq_ignore_ascii_case("attachment"));
    if !attached
        && (mime.is_empty()
            || matches!(
                mime.as_str(),
                "text/html"
                    | "application/xhtml+xml"
                    | "application/json"
                    | "application/xml"
                    | "text/xml"
            )
            || mime.ends_with("+json"))
    {
        return Err(unavailable());
    }
    if response
        .content_length()
        .is_some_and(|n| n > MAX_DOWNLOAD_BYTES as u64)
    {
        return Err(too_large());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if chunk.len() > MAX_DOWNLOAD_BYTES - bytes.len() {
            return Err(too_large());
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() && file.size != Some(0) {
        return Err(unavailable());
    }
    Ok((file, bytes))
}

pub(crate) async fn download(
    client: &Client,
    link: &Url,
    mid: &str,
    id: &str,
) -> Result<(AttachmentInfo, Vec<u8>)> {
    if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::invalid("附件编号无效"));
    }
    tokio::time::timeout(Duration::from_secs(45), fetch(client, link, mid, id))
        .await
        .map_err(|_| unavailable())?
        .map_err(|e| match e.code {
            "NETWORK_CHANGED"
            | "WEBVPN_EXPIRED"
            | "SESSION_EXPIRED"
            | "INVALID_REQUEST"
            | "MAIL_ATTACHMENT_TOO_LARGE" => e,
            _ => unavailable(),
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_listed_parts_are_exposed_and_names_are_safe() {
        let mut data = json!({});
        let raw = json!({"text":{"id":1},"html":{"id":2},"attachments":[
            {"id":1}, {"id":"2"}, {"id":"3.1", "fileName":"../文件.pdf","size":"7","url":"https://example.invalid/private"},
            {"id":4,"name":"C:\\folder\\CON.txt"}, {"id":4,"name":"ignored"}, {"id":"../"},
            {"id":5,"filename":"https://example.invalid/private?sid=private"}, {"id":6,"name":"a\n\u{202e}txt.exe"},
            {"external":"private"}, {"id":0}, {"id":"1&sid=private"}
        ]});
        describe("message", &raw, &mut data);
        assert_eq!(data["attachmentCount"], 11);
        let files = data["attachments"].as_array().unwrap();
        assert_eq!(files.len(), 4);
        assert_eq!(files[0]["name"], "文件.pdf");
        assert_eq!(files[0]["size"], 7);
        assert_eq!(files[1]["name"], "_CON.txt");
        assert_eq!(files[2]["name"], "附件-7.bin");
        assert_eq!(files[3]["name"], "a__txt.exe");
        assert!(!data.to_string().contains("private"));
        assert_ne!(files[0]["id"], parts("another", &raw)[0].1.id);
    }
}
