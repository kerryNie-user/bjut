use crate::{Course, Error, Result, Session};
use bytes::Bytes;
use serde::Serialize;
use std::sync::Arc;
use url::Url;

/// A resource from a verified course page. Serializing metadata cannot leak
/// the signed URL, exported text or an authenticated download capability.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct File {
    pub id: String,
    pub course_id: String,
    pub course_name: String,
    pub name: String,
    pub version: String,
    pub folders: Vec<String>,
    #[serde(skip)]
    url: Option<Url>,
    #[serde(skip)]
    pub(crate) text: Option<String>,
    #[serde(skip)]
    owner: Arc<()>,
}
impl File {
    pub(crate) fn new(
        course: &Course,
        path: &[String],
        id: impl Into<String>,
        name: String,
        version: impl Into<String>,
        url: Option<Url>,
    ) -> Self {
        Self {
            id: id.into(),
            course_id: course.id.clone(),
            course_name: course.name.clone(),
            name,
            version: version.into(),
            folders: path.to_vec(),
            text: None,
            url,
            owner: course.owner.clone(),
        }
    }
    pub fn text(&self) -> Option<&str> {
        self.text.as_deref()
    }
    #[cfg(feature = "test-support")]
    pub fn sample(course: &Course) -> Self {
        Self::new(
            course,
            &[],
            "sample",
            "file.pdf".into(),
            "version",
            Some(Url::parse("https://mooc1.chaoxing.com/file?signed=secret").unwrap()),
        )
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileInfo {
    pub name: String,
    pub content_type: Option<String>,
    /// None for encoded or chunked data without an authoritative decoded size.
    pub size: Option<u64>,
}

enum Body {
    Remote(reqwest::Response),
    Text(Option<Bytes>),
}

/// Dropping this value aborts the transfer. The caller controls persistence.
pub struct Download {
    info: FileInfo,
    body: Body,
    received: u64,
    finished: bool,
    failed: bool,
}
fn incomplete() -> Error {
    Error::new(502, "LEARNING_INCOMPLETE", "文件不完整，请重新下载")
}
impl Download {
    pub fn info(&self) -> &FileInfo {
        &self.info
    }
    pub fn bytes_received(&self) -> u64 {
        self.received
    }
    /// Read until None to verify the expected size. A failure is terminal.
    pub async fn next_chunk(&mut self) -> Result<Option<Bytes>> {
        if self.failed {
            return Err(incomplete());
        }
        if self.finished {
            return Ok(None);
        }
        let chunk = match &mut self.body {
            Body::Remote(response) => match response.chunk().await {
                Ok(data) => data,
                Err(_) => {
                    self.failed = true;
                    return Err(incomplete());
                }
            },
            Body::Text(text) => text.take(),
        };
        if let Some(data) = chunk {
            let next = self.received.checked_add(data.len() as u64);
            if next.is_none_or(|next| self.info.size.is_some_and(|bytes| next > bytes)) {
                self.failed = true;
                return Err(incomplete());
            }
            self.received = next.expect("checked length");
            return Ok(Some(data));
        }
        if self.received == 0 || self.info.size.is_some_and(|size| size != self.received) {
            self.failed = true;
            return Err(incomplete());
        }
        self.finished = true;
        Ok(None)
    }
}

impl Session {
    /// Obtain metadata and the byte stream in one request. Signed URLs may be
    /// short-lived, so callers need not perform a separate HEAD request.
    pub async fn download(&self, file: &File) -> Result<Download> {
        if !Arc::ptr_eq(&file.owner, &self.owner) {
            return Err(Error::owner());
        }
        let (body, content_type, size) = if let Some(text) = &file.text {
            (
                Body::Text(Some(Bytes::copy_from_slice(text.as_bytes()))),
                Some("text/plain; charset=utf-8".into()),
                Some(text.len() as u64),
            )
        } else {
            let url = file
                .url
                .as_ref()
                .ok_or_else(|| Error::invalid("请重新查询下载地址"))?;
            let response = self.transfer(url).await?;
            let content_type = response
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .map(str::to_owned);
            if response.url().host_str() == Some("passport2.chaoxing.com") {
                return Err(Error::expired());
            }
            if content_type
                .as_ref()
                .is_some_and(|v| re!(r"(?i)text/html|application/json").is_match(v))
                && !re!(r"(?i)\.(html?|json)$").is_match(&file.name)
            {
                return Err(Error::changed("下载返回了登录页或错误信息，未保存为课件"));
            }
            // No Range was requested. A 206 reply is not a complete file,
            // even when the received bytes match its own Content-Length.
            if response.status() == http::StatusCode::PARTIAL_CONTENT
                || response.headers().contains_key("content-range")
            {
                return Err(incomplete());
            }
            let size = if response.headers().contains_key("content-encoding") {
                None
            } else if let Some(raw) = response.headers().get("content-length") {
                Some(
                    raw.to_str()
                        .ok()
                        .and_then(|s| s.parse().ok())
                        .ok_or_else(incomplete)?,
                )
            } else {
                response.content_length()
            };
            (Body::Remote(response), content_type, size)
        };
        Ok(Download {
            info: FileInfo {
                name: file.name.clone(),
                content_type,
                size,
            },
            body,
            received: 0,
            finished: false,
            failed: false,
        })
    }
}
