#![cfg_attr(all(windows, not(test)), windows_subsystem = "windows")]
use axum::{
    Json, Router,
    extract::{Request, State},
    http::{Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::get,
};
use serde_json::{Value, json};
use std::{
    env,
    path::PathBuf,
    sync::{Arc, atomic::AtomicBool},
};
use tokio_util::sync::CancellationToken;
#[cfg(any(test, not(feature = "protected-ui")))]
use tower_http::services::{ServeDir, ServeFile};
#[cfg(any(test, not(feature = "protected-ui")))]
type StaticSite = PathBuf;
#[cfg(all(feature = "protected-ui", not(test)))]
mod protected_ui;
#[cfg(all(feature = "protected-ui", not(test)))]
use protected_ui::Site as StaticSite;

macro_rules! re {
    ($pattern:literal) => {{
        static RE: std::sync::LazyLock<regex::Regex> =
            std::sync::LazyLock::new(|| regex::Regex::new($pattern).expect("regex"));
        &*RE
    }};
}
mod academic;
mod accounts;
mod campus;
mod changes;
mod db;
mod error;
mod github;
mod grades;
mod learning;
mod network;
mod platform;
mod reminders;
mod scheduler;
mod settings;
use bjut_sdk::transport;
mod updates;
mod webvpn;
use error::{Error, Result};
type App = Arc<Server>;
struct Server {
    db: db::Db,
    csrf: String,
    domain: PathBuf,
    account: tokio::sync::Mutex<()>,
    network_login: tokio::sync::Mutex<()>,
    reschedule: tokio::sync::Notify,
    schedule: scheduler::Service,
    webvpn: webvpn::Connection,
    campus_routes: Arc<transport::campus::Routes>,
    github: github::Service,
    restarting: AtomicBool,
    shutdown: CancellationToken,
    academics: academic::Academic,
    campus: campus::Campus,
    learning: learning::Learning,
    reminders: reminders::Service,
    network: network::Network,
    updates: updates::Updates,
}
impl Server {
    fn open(path: PathBuf, data: PathBuf) -> Result<App> {
        let db = db::Db::open(&path)?;
        grades::normalize(&db)?;
        Ok(Arc::new(Self {
            db,
            csrf: hex::encode(rand::random::<[u8; 32]>()),
            domain: platform::domain_file(&data),
            account: Default::default(),
            network_login: Default::default(),
            reschedule: Default::default(),
            schedule: Default::default(),
            webvpn: Default::default(),
            campus_routes: Default::default(),
            github: Default::default(),
            restarting: Default::default(),
            shutdown: CancellationToken::new(),
            academics: Default::default(),
            campus: Default::default(),
            learning: learning::Learning::new(data.join("learning")),
            reminders: reminders::Service::default(),
            network: network::Network::default(),
            updates: updates::Updates::new(data.join("updates")),
        }))
    }
}
// Local snapshots and system tools use both text and numeric identifiers.
fn string(v: &Value) -> String {
    match v {
        Value::String(value) => value.trim().to_owned(),
        Value::Number(value) => value.to_string(),
        _ => String::new(),
    }
}

fn digest(data: impl AsRef<[u8]>) -> String {
    use sha2::Digest;
    hex::encode(sha2::Sha256::digest(data))
}
fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

async fn guard(State(app): State<App>, req: Request, next: Next) -> Result<Response> {
    let domain = match tokio::fs::read_to_string(&app.domain).await {
        Ok(text) => settings::domain(&text)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => "bjut.com".into(),
        Err(e) => return Err(e.into()),
    };
    let headers = req.headers();
    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if host != domain && !re!(r"^(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?$").is_match(&host) {
        return Err(Error::new(403, "FORBIDDEN_HOST", "不允许的请求主机"));
    }
    let api = req.uri().path().starts_with("/api/");
    if api && !matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS) {
        let origin = headers
            .get(header::ORIGIN)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default();
        if !matches!(
            origin,
            "http://127.0.0.1:4318"
                | "http://localhost:4318"
                | "http://127.0.0.1:4319"
                | "http://localhost:4319"
                | "http://bjut.com"
                | "http://www.bjut.com"
        ) && origin != format!("http://{domain}")
        {
            return Err(Error::new(403, "FORBIDDEN_ORIGIN", "不允许的请求来源"));
        }
        if headers.get("x-csrf-token").and_then(|v| v.to_str().ok()) != Some(&app.csrf) {
            return Err(Error::new(403, "INVALID_CSRF", "CSRF 令牌无效"));
        }
    }
    let mut response = next.run(req).await;
    // Query and path extractors reject malformed parameters before a handler runs.
    // Keep the same JSON contract without reflecting query values back to the client.
    if api
        && response.status() == StatusCode::BAD_REQUEST
        && !response
            .headers()
            .get(header::CONTENT_TYPE)
            .is_some_and(|v| v.as_bytes().starts_with(b"application/json"))
    {
        response = Error::invalid("请求参数无效").into_response();
    }
    if api && !response.headers().contains_key(header::CACHE_CONTROL) {
        response.headers_mut().insert(
            header::CACHE_CONTROL,
            header::HeaderValue::from_static("no-store"),
        );
    }
    Ok(response)
}
async fn missing() -> Response {
    (
        StatusCode::NOT_FOUND,
        Json(json!({"code":"NOT_FOUND","message":"找不到请求的资源"})),
    )
        .into_response()
}
fn router(app: App, dist: Option<StaticSite>) -> Router {
    let mut router = Router::new()
        .route(
            "/api/health",
            get(|| async { Json(json!({"status":"ok"})) }),
        )
        .route(
            "/api/session",
            get(|State(s): State<App>| async move { Json(json!({"csrfToken":s.csrf})) }),
        )
        .merge(grades::routes())
        .merge(settings::routes())
        .merge(accounts::routes())
        .merge(scheduler::routes())
        .merge(github::routes())
        .merge(webvpn::routes())
        .merge(updates::routes())
        .route("/api/changes/take", axum::routing::post(changes::take))
        .merge(academic::routes())
        .merge(campus::routes())
        .merge(network::routes())
        .merge(learning::routes())
        .merge(reminders::routes())
        .route("/api/{*path}", axum::routing::any(missing));
    if let Some(dist) = dist {
        #[cfg(any(test, not(feature = "protected-ui")))]
        {
            router = router.fallback_service(
                ServeDir::new(&dist).fallback(ServeFile::new(dist.join("index.html"))),
            );
        }
        #[cfg(all(feature = "protected-ui", not(test)))]
        {
            router = router.fallback(get(move |uri: axum::http::Uri| {
                let site = dist.clone();
                async move { site.serve(uri) }
            }));
        }
    }
    router
        .layer(middleware::from_fn_with_state(app.clone(), guard))
        .with_state(app)
}
async fn signal(shutdown: CancellationToken) {
    #[cfg(unix)]
    {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("SIGTERM");
        tokio::select! {_=term.recv()=>(),_=tokio::signal::ctrl_c()=>(),_=shutdown.cancelled()=>()}
    }
    #[cfg(not(unix))]
    tokio::select! {_=tokio::signal::ctrl_c()=>(),_=shutdown.cancelled()=>()}
    shutdown.cancel();
}
#[tokio::main(worker_threads = 3)]
async fn main() -> std::result::Result<(), Box<dyn std::error::Error>> {
    let mut args = env::args_os().skip(1);
    #[cfg(not(target_os = "macos"))]
    let mut packaged = false;
    if let Some(arg) = args.next() {
        match arg.to_str() {
            Some("--webvpn-login") => return webvpn::window::open(),
            #[cfg(not(target_os = "macos"))]
            Some("--apply-domain") => {
                let domain = args.next();
                platform::configure_domain(domain.as_deref().and_then(|s| s.to_str()), false)?;
                return Ok(());
            }
            #[cfg(not(target_os = "macos"))]
            Some("--remove-domain") => {
                platform::configure_domain(None, true)?;
                return Ok(());
            }
            #[cfg(not(target_os = "macos"))]
            Some("--open") => {
                platform::open_local().await?;
                return Ok(());
            }
            #[cfg(not(target_os = "macos"))]
            Some("--serve") => packaged = true,
            #[cfg(windows)]
            Some("--restart") => {
                packaged = true;
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            }
            #[cfg(all(feature = "protected-ui", not(test)))]
            Some("--verify-ui") => {
                let dir = PathBuf::from(args.next().ok_or("缺少网页资源目录")?);
                StaticSite::verify_package(&dir)?;
                return Ok(());
            }
            Some("--version") => {
                println!("BJUT {}", env!("CARGO_PKG_VERSION"));
                return Ok(());
            }
            #[cfg(target_os = "macos")]
            Some(mode @ ("--install" | "--install-no-open" | "--verify-bundle")) => {
                let resources = PathBuf::from(args.next().ok_or("缺少安装资源")?);
                if let Err(e) = platform::install(&resources, mode).await {
                    eprintln!("{}", e.message);
                    std::process::exit(1)
                }
                return Ok(());
            }
            _ => return Err("参数无效".into()),
        }
    }
    let data = platform::data_dir("GradeArchive");
    let db = env::var_os("GRADE_ARCHIVE_DATABASE")
        .map(PathBuf::from)
        .unwrap_or_else(|| data.join("grades.sqlite"));
    let port = env::var("GRADE_ARCHIVE_PORT")
        .unwrap_or_else(|_| "4319".into())
        .parse::<std::num::NonZeroU16>()?;
    let dist = (env::var("GRADE_ARCHIVE_SERVE_STATIC").as_deref() == Ok("1"))
        .then(|| PathBuf::from("dist"));
    #[cfg(not(target_os = "macos"))]
    let dist = if packaged {
        let assets = env::current_exe()?
            .parent()
            .ok_or("缺少安装目录")?
            .join("dist");
        if !assets.join("index.html").is_file() {
            return Err("缺少网页资源".into());
        }
        Some(assets)
    } else {
        dist
    };
    #[cfg(all(feature = "protected-ui", not(test)))]
    let dist = dist.as_deref().map(StaticSite::load).transpose()?;
    let listener =
        tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port.get())).await?;
    let app = Server::open(db, data)?;
    // Complete the one-time split before a scheduled sync or network login.
    // If the OS vault is locked, leave unfinished services pending for next launch.
    if !matches!(
        tokio::time::timeout(std::time::Duration::from_secs(15), accounts::migrate(&app)).await,
        Ok(Ok(()))
    ) {
        eprintln!("账号尚未导入，请解锁后重试，或在设置中重新保存。");
    }
    let router = router(app.clone(), dist);
    let background = env::var("GRADE_ARCHIVE_DISABLE_BACKGROUND").as_deref() != Ok("1");
    network::start(app.clone(), background);
    if background {
        webvpn::start(app.clone());
        scheduler::start(app.clone());
        github::start(app.clone());
        reminders::start(app.clone());
    }
    println!("BJUT {} 127.0.0.1:{port}", env!("CARGO_PKG_VERSION"));
    #[cfg(windows)]
    if packaged && port.get() == 4319 {
        platform::serve_domain(router.clone(), app.shutdown.clone()).await;
    }
    let stop = app.shutdown.clone();
    axum::serve(listener, router)
        .with_graceful_shutdown(signal(stop))
        .await?;
    network::shutdown(&app).await;
    learning::shutdown(&app).await;
    Ok(())
}

#[cfg(test)]
mod tests;
