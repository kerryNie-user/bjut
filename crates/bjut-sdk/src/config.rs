use crate::{Error, Result, transport::campus::SCHOOL};
use url::Url;

/// The authentication portal always uses a physical Wi-Fi connection.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum AccessPolicy {
    #[default]
    DirectOnly,
    /// Try a verified WebVPN session only when a direct route cannot be opened.
    Auto,
}

#[derive(Clone, Debug)]
pub struct Config {
    pub academic_site: Url,
    pub academic_timeout_seconds: u64,
    pub access: AccessPolicy,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            academic_site: Url::parse(SCHOOL).expect("school origin"),
            academic_timeout_seconds: 20,
            access: AccessPolicy::DirectOnly,
        }
    }
}
impl Config {
    pub fn validate(&self) -> Result<()> {
        let base = &self.academic_site;
        if base.scheme() != "https"
            || !base.username().is_empty()
            || base.password().is_some()
            || !matches!(self.academic_timeout_seconds, 1..=300)
        {
            return Err(Error::invalid("教务地址或超时配置无效"));
        }
        Ok(())
    }
}
