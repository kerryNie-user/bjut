//! Failures carry stable codes. Upstream response bodies, credentials and URLs
//! are intentionally excluded, including from Debug and Display.
use http::StatusCode;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum ErrorKind {
    InvalidInput,
    Authentication,
    NeedsInteraction,
    SessionExpired,
    IdentityMismatch,
    NetworkChanged,
    Network,
    UpstreamChanged,
    Incomplete,
    OutcomeUnknown,
    Conflict,
    Internal,
}

pub type Result<T> = std::result::Result<T, Error>;
#[derive(Clone, Debug)]
#[non_exhaustive]
pub struct Error {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
}
impl Error {
    pub fn kind(&self) -> ErrorKind {
        use ErrorKind::*;
        match self.code {
            "WEBVPN_REQUIRED" | "CAPTCHA_REQUIRED" | "ENROLLMENT_REVIEW" => NeedsInteraction,
            "WEBVPN_ACCOUNT" | "ACCOUNT_MISMATCH" => IdentityMismatch,
            "WEBVPN_EXPIRED" | "SESSION_EXPIRED" | "JWGL_SESSION_EXPIRED" => SessionExpired,
            "PARSER_CHANGED" => UpstreamChanged,
            "NETWORK_CHANGED" => NetworkChanged,
            "MAIL_UNCERTAIN" | "PLAN_UNVERIFIED" | "DEVICE_UNVERIFIED" => OutcomeUnknown,
            "RANKINGS_INCOMPLETE" | "TIMETABLE_NOT_OPEN" => Incomplete,
            "JWGL_RATE_LIMITED" | "JWGL_TIMEOUT" | "ENROLLMENT_LIMIT" => Network,
            _ => match self.status.as_u16() {
                401 | 403 => Authentication,
                409 => Conflict,
                400..=499 => InvalidInput,
                502..=504 => Network,
                _ => Internal,
            },
        }
    }

    pub fn new(status: u16, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::from_u16(status).expect("status"),
            code,
            message: message.into(),
        }
    }
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new(400, "INVALID_REQUEST", message)
    }
    pub fn conflict(message: impl Into<String>) -> Self {
        Self::new(409, "DATA_INTEGRITY", message)
    }
    pub fn parse() -> Self {
        Self::new(502, "PARSER_CHANGED", "暂时无法解析服务返回的数据")
    }
    pub fn remote() -> Self {
        Self::new(502, "REMOTE_REQUEST_FAILED", "暂时无法连接目标服务")
    }
    pub fn interaction(message: impl Into<String>) -> Self {
        Self::new(401, "CAPTCHA_REQUIRED", message)
    }
    pub fn auth(message: impl Into<String>) -> Self {
        Self::new(401, "AUTHENTICATION_FAILED", message)
    }
    pub fn internal() -> Self {
        Self::new(500, "INTERNAL_ERROR", "操作暂时无法完成，请稍后重试")
    }
}
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} {}", self.code, self.message)
    }
}
impl std::error::Error for Error {}
impl From<std::io::Error> for Error {
    fn from(_: std::io::Error) -> Self {
        Self::remote()
    }
}
impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        Self::parse()
    }
}
impl From<reqwest::Error> for Error {
    fn from(_: reqwest::Error) -> Self {
        Self::remote()
    }
}
impl From<url::ParseError> for Error {
    fn from(_: url::ParseError) -> Self {
        Self::parse()
    }
}
