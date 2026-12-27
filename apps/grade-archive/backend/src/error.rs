use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::json;
pub type Result<T> = std::result::Result<T, Error>;
#[derive(Clone, Debug)]
pub struct Error {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
}
impl Error {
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
    pub fn missing() -> Self {
        Self::new(400, "MISSING_CREDENTIALS", "尚未配置教务系统账号密码")
    }
    pub fn parse() -> Self {
        Self::new(502, "PARSER_CHANGED", "教务数据暂时无法读取")
    }
    pub fn remote() -> Self {
        Self::new(502, "REMOTE_REQUEST_FAILED", "教务暂时无法连接")
    }
    pub fn auth(message: impl Into<String>) -> Self {
        Self::new(401, "AUTHENTICATION_FAILED", message)
    }
    pub fn internal() -> Self {
        Self::new(500, "INTERNAL_ERROR", "操作暂时无法完成，请稍后重试")
    }
    pub fn unsupported() -> Self {
        Self::new(501, "PLATFORM_UNSUPPORTED", "当前系统暂不支持此功能")
    }
}
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} {}", self.code, self.message)
    }
}
impl std::error::Error for Error {}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (
            self.status,
            [(axum::http::header::CACHE_CONTROL, "no-store")],
            Json(json!({"code":self.code,"message":self.message})),
        )
            .into_response()
    }
}
impl From<rusqlite::Error> for Error {
    fn from(err: rusqlite::Error) -> Self {
        eprintln!("数据库操作失败 {:?}", err.sqlite_error_code());
        Self::internal()
    }
}
impl From<std::io::Error> for Error {
    fn from(err: std::io::Error) -> Self {
        if err.kind() == std::io::ErrorKind::StorageFull {
            Self::new(500, "IO_ERROR", "磁盘空间不足")
        } else {
            Self::new(500, "IO_ERROR", "无法读写本机文件，请检查文件权限")
        }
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

// Do not reflect malformed request bodies, credentials or upstream URLs.
pub struct Input(pub serde_json::Value);
impl<S: Send + Sync> axum::extract::FromRequest<S> for Input {
    type Rejection = Error;
    async fn from_request(req: axum::extract::Request, state: &S) -> Result<Self> {
        let body = axum::body::Bytes::from_request(req, state)
            .await
            .map_err(|_| Error::invalid("请求过大"))?;
        if body.is_empty() {
            return Ok(Self(json!({})));
        }
        serde_json::from_slice(&body)
            .map(Self)
            .map_err(|_| Error::invalid("请求格式无效"))
    }
}
