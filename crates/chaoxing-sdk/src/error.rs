use http::StatusCode;
pub type Result<T> = std::result::Result<T, Error>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum ErrorKind {
    InvalidInput,
    Authentication,
    NeedsInteraction,
    SessionExpired,
    Network,
    UpstreamChanged,
    Interrupted,
    Cancelled,
}
#[derive(Clone, Debug)]
#[non_exhaustive]
pub struct Error {
    pub code: &'static str,
    pub message: String,
    pub status: StatusCode,
}
impl Error {
    pub fn kind(&self) -> ErrorKind {
        use ErrorKind::*;
        match self.code {
            "LEARNING_LOGIN" => Authentication,
            "LEARNING_VERIFICATION" => NeedsInteraction,
            "LEARNING_EXPIRED" | "LEARNING_OWNER" => SessionExpired,
            "LEARNING_TLS" | "LEARNING_NETWORK" | "LEARNING_HTTP" => Network,
            "LEARNING_INCOMPLETE" => Interrupted,
            "LEARNING_CANCELLED" => Cancelled,
            "INVALID_REQUEST" => InvalidInput,
            _ => UpstreamChanged,
        }
    }
    pub fn cancelled() -> Self {
        Self::new(409, "LEARNING_CANCELLED", "请求已取消")
    }
    pub(crate) fn new(status: u16, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::from_u16(status).expect("status"),
            code,
            message: message.into(),
        }
    }
    pub(crate) fn invalid(message: impl Into<String>) -> Self {
        Self::new(400, "INVALID_REQUEST", message)
    }
    pub(crate) fn changed(message: impl Into<String>) -> Self {
        Self::new(502, "LEARNING_CHANGED", message)
    }
    pub(crate) fn expired() -> Self {
        Self::new(401, "LEARNING_EXPIRED", "学习通登录已失效")
    }
    pub(crate) fn owner() -> Self {
        Self::new(409, "LEARNING_OWNER", "请在当前会话中重新查询课程和资料")
    }
}
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} {}", self.code, self.message)
    }
}
impl std::error::Error for Error {}
impl From<url::ParseError> for Error {
    fn from(_: url::ParseError) -> Self {
        Self::changed("学习通链接无效")
    }
}
impl From<serde_json::Error> for Error {
    fn from(_: serde_json::Error) -> Self {
        Self::changed("学习通数据格式无效")
    }
}
impl From<reqwest::Error> for Error {
    fn from(_: reqwest::Error) -> Self {
        Self::new(502, "LEARNING_NETWORK", "学习通网络请求失败")
    }
}
