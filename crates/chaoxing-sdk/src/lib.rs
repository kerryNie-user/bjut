//! Chaoxing course discovery, read-only course content and streaming downloads.
//! A new login owns a new cookie jar. No files or settings are created.
#![forbid(unsafe_code)]

use serde_json::{Value, json};
macro_rules! re {
    ($pattern:literal) => {{
        static RE: std::sync::LazyLock<regex::Regex> =
            std::sync::LazyLock::new(|| regex::Regex::new($pattern).expect("regex"));
        &*RE
    }};
}

mod content;
mod download;
mod error;
mod html;
mod scan;
mod session;
mod tasks;
pub use content::Section;
pub use download::{Download, File, FileInfo};
pub use error::{Error, ErrorKind, Result};
pub use scan::{Catalog, ContentKind, Course, Folder, Materials, Reading, ScanSink};
#[cfg(feature = "test-support")]
pub use session::Fixture;
pub use session::{ChaoxingClient, PageFuture, RequestPolicy, Session};
pub use tasks::{Task, TaskKind, TaskList};

fn digest(data: impl AsRef<[u8]>) -> String {
    use sha2::Digest;
    hex::encode(sha2::Sha256::digest(data))
}

#[cfg(test)]
mod tests {
    use crate::{Course, session::Page};
    use url::Url;
    pub fn course() -> Course {
        Course {
            id: "1-2".into(),
            class_id: "2".into(),
            course_id: "1".into(),
            cpi: "3".into(),
            name: "示例课".into(),
            url: Url::parse("https://mooc1.chaoxing.com/stu").unwrap(),
            owner: Default::default(),
        }
    }
    pub fn page(html: &str) -> Page {
        Page {
            url: course().url,
            html: html.into(),
        }
    }
}
