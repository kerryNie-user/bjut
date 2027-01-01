#[cfg(test)]
mod commands_test;
mod identity;
mod mail;
mod output;

use bjut_sdk::{AccessPolicy, BjutClient, Config, ErrorKind};
use clap::{Parser, Subcommand, ValueEnum};
use identity::Identity;
use mail::Mail;
use serde_json::{Value, json};
use std::process::ExitCode;

#[derive(Parser)]
#[command(
    version,
    about = "BJUT 独立命令行客户端",
    disable_help_subcommand = true
)]
struct Cli {
    /// 以 JSON 输出结果，错误仅写入标准错误
    #[arg(long, global = true)]
    json: bool,
    /// 从标准输入依次读取账号和密码两行。与 --saved 同用时只读账号
    #[arg(long, global = true)]
    credentials_stdin: bool,
    /// 只使用 BJUT 桌面端当前账号，未登录时直接报错
    #[arg(long, global = true, conflicts_with_all = ["manual","credentials_stdin","saved"])]
    desktop: bool,
    /// 忽略桌面账号，交互输入本次凭据
    #[arg(long, global = true, conflicts_with_all = ["saved","credentials_stdin"])]
    manual: bool,
    /// 从独立 CLI 钥匙串读取该账号的凭据
    #[arg(long, global = true)]
    saved: bool,
    /// 直连失败时允许使用 WebVPN
    #[arg(long, global = true)]
    webvpn: bool,
    #[command(subcommand)]
    command: Command,
}

#[derive(Clone, Copy, ValueEnum, PartialEq, Eq)]
enum Service {
    Jwglxt,
    My,
    Webvpn,
    Network,
    Learning,
}
impl Service {
    fn id(self) -> &'static str {
        match self {
            Self::Jwglxt => "jwglxt",
            Self::My => "my",
            Self::Webvpn => "webvpn",
            Self::Network => "network",
            Self::Learning => "learning",
        }
    }
}

#[derive(Subcommand)]
enum Command {
    /// 仅检查桌面端是否已选择账号，无需解锁密码或联网
    #[cfg(feature = "desktop-profile")]
    Account {
        #[arg(long, value_enum, default_value = "my")]
        service: Service,
    },
    /// 验证本次登录，不默认保存
    Login {
        #[arg(long, value_enum, default_value = "jwglxt")]
        service: Service,
        /// 将本次验证通过的凭据保存到独立 CLI 钥匙串
        #[arg(long, conflicts_with_all = ["saved","desktop"])]
        save: bool,
    },
    /// 读取课表，可指定学期
    Timetable {
        #[arg(long,value_parser=term)]
        term: Option<String>,
    },
    /// 读取当前或指定学期考试
    Exams {
        #[arg(long,value_parser=term)]
        term: Option<String>,
    },
    /// 查询空教室。省略日期时列出校区编号、节次和日期范围
    Classrooms {
        #[arg(long,requires_all=["campus","first","last"])]
        date: Option<chrono::NaiveDate>,
        /// 跨天查询的最后一天，默认与开始日期相同
        #[arg(long, requires = "date")]
        end_date: Option<chrono::NaiveDate>,
        #[arg(long, requires = "date")]
        campus: Option<String>,
        #[arg(long, requires = "date", value_parser = clap::value_parser!(u32).range(1..=24))]
        first: Option<u32>,
        #[arg(long, requires = "date", value_parser = clap::value_parser!(u32).range(1..=24))]
        last: Option<u32>,
        #[arg(long, requires = "date")]
        building: Option<String>,
        #[arg(long, requires = "date")]
        kind: Option<String>,
    },
    /// MY 邮箱，只读取摘要
    Mail {
        #[command(subcommand)]
        command: Mail,
    },
    /// 检查联网状态或查询网费
    Network {
        #[command(subcommand)]
        command: Network,
    },
    /// 获取学习通数据
    Learning {
        #[command(subcommand)]
        command: Learning,
    },
    /// 读取成绩
    Grades {
        /// 同时查询预览与正式排名
        #[arg(long)]
        rankings: bool,
    },
}

#[derive(Subcommand)]
enum Learning {
    /// 列出课程，不下载文件
    Courses,
}

#[derive(Subcommand)]
enum Network {
    /// 只检测联网状态，不读取凭据，不自动认证
    Status {
        /// 指定已知门户，可避免访问公共连通性探测地址
        #[arg(long, value_enum, default_value = "auto")]
        portal: Portal,
    },
    /// 查询 JFSELF 余额、流量和订购信息
    Billing,
}
#[derive(ValueEnum, Copy, Clone)]
enum Portal {
    Auto,
    Campus,
    Dorm,
}

fn term(input: &str) -> std::result::Result<String, String> {
    if bjut_sdk::jwglxt::valid_term(input) {
        Ok(input.into())
    } else {
        Err("请使用 2026-2027-1 格式的学期".into())
    }
}
struct Failure {
    exit: u8,
    code: &'static str,
    message: String,
    partial: Option<Box<Value>>,
}
impl std::fmt::Debug for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Failure")
            .field("code", &self.code)
            .finish_non_exhaustive()
    }
}
type Result<T> = std::result::Result<T, Failure>;
impl Failure {
    fn new(exit: u8, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            exit,
            code,
            message: message.into(),
            partial: None,
        }
    }

    fn incomplete(message: &str, value: Value) -> Self {
        let mut error = Self::new(6, "INCOMPLETE_RESULT", message);
        error.partial = Some(Box::new(value));
        error
    }
}

fn partial_code(error: bjut_sdk::Error) -> Result<&'static str> {
    match error.kind() {
        // Never expose results from a superseded connection or identity.
        ErrorKind::NetworkChanged | ErrorKind::IdentityMismatch | ErrorKind::SessionExpired => {
            Err(error.into())
        }
        _ => Ok(error.code),
    }
}
impl From<bjut_sdk::Error> for Failure {
    fn from(e: bjut_sdk::Error) -> Self {
        let code = match e.kind() {
            ErrorKind::InvalidInput => 2,
            ErrorKind::Authentication
            | ErrorKind::NeedsInteraction
            | ErrorKind::IdentityMismatch
            | ErrorKind::SessionExpired => 3,
            ErrorKind::Network | ErrorKind::NetworkChanged => 4,
            ErrorKind::UpstreamChanged => 5,
            _ => 6,
        };
        Self::new(code, e.code, e.message)
    }
}

impl From<chaoxing_sdk::Error> for Failure {
    fn from(e: chaoxing_sdk::Error) -> Self {
        use chaoxing_sdk::ErrorKind::*;
        let exit = match e.kind() {
            InvalidInput => 2,
            Authentication | NeedsInteraction | SessionExpired => 3,
            Network | Interrupted => 4,
            UpstreamChanged => 5,
            _ => 6,
        };
        Self::new(exit, e.code, e.message)
    }
}

// MY and its mailboxes may each need the gateway. Share one authorization
// result only within this command, including a prompt that was declined.
fn with_command_gateway<F>(
    client: BjutClient,
    authorize: impl Fn() -> F + Clone + Send + Sync + 'static,
) -> BjutClient
where
    F: Future<Output = bjut_sdk::Result<bjut_sdk::webvpn::Session>> + Send + 'static,
{
    let verification = std::sync::Arc::new(tokio::sync::OnceCell::new());
    client.with_gateway_provider(move || {
        let verification = verification.clone();
        let authorize = authorize.clone();
        async move { verification.get_or_init(authorize).await.clone() }
    })
}

fn campus(cli: &Cli, user: Option<&Identity>) -> Result<BjutClient> {
    let Some(user) = user else {
        return Ok(BjutClient::new(Config::default())?);
    };
    user.check_current()?;
    #[cfg(feature = "desktop-profile")]
    let desktop = user.selection.is_some();
    #[cfg(not(feature = "desktop-profile"))]
    let desktop = false;
    let automatic = cli.webvpn || desktop;
    let config = Config {
        access: if automatic {
            AccessPolicy::Auto
        } else {
            AccessPolicy::DirectOnly
        },
        ..Config::default()
    };
    let client = BjutClient::new(config)?;
    if !automatic {
        return Ok(client);
    }
    let owner = user.username.clone();
    let saved = cli.saved;
    Ok(with_command_gateway(client, move || {
        let owner = owner.clone();
        async move {
            #[cfg(feature = "desktop-profile")]
            if desktop {
                let required = bjut_sdk::transport::campus::requires_gateway;
                let selection = bjut_profile::Profile::current()
                    .gateway(&owner)
                    .map_err(|_| required())?
                    .ok_or_else(required)?;
                let credentials = selection.read().await.map_err(|_| required())?;
                return bjut_sdk::webvpn::WebVpn
                    .finish(&owner, &credentials.secret)
                    .await;
            }
            let secret = identity::ticket(saved, &owner)
                .map_err(|_| bjut_sdk::transport::campus::requires_gateway())?;
            bjut_sdk::webvpn::WebVpn.finish(&owner, &secret).await
        }
    }))
}

async fn run(cli: &Cli) -> Result<Value> {
    let identity = async |service| {
        if service == Service::Learning && cli.webvpn {
            return Err(Failure::new(
                2,
                "INVALID_INPUT",
                "学习通使用独立连接，请去掉 --webvpn",
            ));
        }
        Identity::resolve(cli, service).await
    };
    execute(
        cli,
        identity,
        |user| campus(cli, user),
        &chaoxing_sdk::ChaoxingClient::new(),
    )
    .await
}

async fn execute(
    cli: &Cli,
    identity: impl AsyncFn(Service) -> Result<Identity>,
    campus: impl Fn(Option<&Identity>) -> Result<BjutClient>,
    learning: &chaoxing_sdk::ChaoxingClient,
) -> Result<Value> {
    let academic = || async {
        let user = identity(Service::Jwglxt).await?;
        Ok::<_, Failure>(
            campus(Some(&user))?
                .jwglxt()
                .login(user.credentials())
                .await?,
        )
    };
    match &cli.command {
        #[cfg(feature = "desktop-profile")]
        Command::Account { service } => {
            let selected = identity::selected(*service)?;
            Ok(json!({"service":service.id(),"source":"desktop","selected":selected}))
        }
        Command::Login { service, save } => {
            let user = identity(*service).await?;
            match service {
                Service::Learning => {
                    learning.login(&user.username, &user.secret).await?;
                }
                Service::Jwglxt => {
                    campus(Some(&user))?
                        .jwglxt()
                        .login(user.credentials())
                        .await?;
                }
                Service::My => {
                    campus(Some(&user))?.my().login(user.credentials()).await?;
                }
                Service::Network => {
                    campus(Some(&user))?
                        .network()
                        .login(user.credentials())
                        .await?;
                }
                Service::Webvpn => {
                    bjut_sdk::webvpn::WebVpn
                        .finish(&user.username, &user.secret)
                        .await?;
                }
            }
            user.check_current()?;
            if *save {
                user.save(*service)?;
            }
            Ok(json!({"service":service.id(),"authenticated":true,"saved":save}))
        }
        Command::Learning {
            command: Learning::Courses,
        } => {
            let user = identity(Service::Learning).await?;
            let session = learning.login(&user.username, &user.secret).await?;
            Ok(json!({"courses":session.courses().await?}))
        }
        Command::Network {
            command: Network::Billing,
        } => {
            let user = identity(Service::Network).await?;
            let session = campus(Some(&user))?
                .network()
                .login(user.credentials())
                .await?;
            Ok(json!(session.billing().await?))
        }
        Command::Network {
            command: Network::Status { portal },
        } => {
            use bjut_sdk::network::Environment;
            let hint = match portal {
                Portal::Auto => Environment::Unknown,
                Portal::Campus => Environment::Campus,
                Portal::Dorm => Environment::Dorm,
            };
            let client = campus(None)?;
            let observation = client.network().probe(hint).await?;
            Ok(json!(observation.status()))
        }
        Command::Timetable { term } => {
            let session = academic().await?;
            Ok(json!(session.timetable(term.as_deref()).await?))
        }
        Command::Exams { term } => {
            let session = academic().await?;
            Ok(json!(session.exams(term.as_deref()).await?))
        }
        Command::Classrooms {
            date,
            end_date,
            campus,
            first,
            last,
            building,
            kind,
        } => {
            use bjut_sdk::jwglxt::classrooms::Search;
            if let (Some(date), Some(first), Some(last)) = (date, first, last) {
                let end = end_date.unwrap_or(*date);
                if end < *date || (end == *date && first > last) {
                    return Err(Failure::new(
                        2,
                        "INVALID_INPUT",
                        "结束日期或节次早于开始时间",
                    ));
                }
            }
            let session = academic().await?;
            let catalog = session.classrooms().await?;
            let (Some(date), Some(campus), Some(first), Some(last)) = (date, campus, first, last)
            else {
                return Ok(json!(catalog.options()));
            };
            let search = Search {
                term: catalog.options().term.clone(),
                date: *date,
                end_date: *end_date,
                campus: campus.clone(),
                building: building.clone().unwrap_or_default(),
                kind: kind.clone().unwrap_or_default(),
                first: *first,
                last: *last,
            };
            Ok(json!(catalog.availability(&search).await?))
        }
        Command::Mail { command } => mail::execute(command, cli, identity, campus).await,
        Command::Grades { rankings } => {
            let session = academic().await?;
            let mut results = json!({"grades":session.grades().await?});
            if *rankings {
                let ranks = session.rankings().await;
                let mut errors = json!({});
                for (name, rows) in [("preview", ranks.preview), ("result", ranks.result)] {
                    results["rankings"][name] = match rows {
                        Ok(list) => json!(list),
                        Err(error) => {
                            errors[name] = json!(partial_code(error)?);
                            Value::Null
                        }
                    };
                }
                if errors.as_object().is_some_and(|e| !e.is_empty()) {
                    results["rankingErrors"] = errors;
                    return Err(Failure::incomplete("成绩已读取，部分排名未能获取", results));
                }
            }
            Ok(results)
        }
    }
}

#[tokio::main]
async fn main() -> ExitCode {
    let cli = match Cli::try_parse() {
        Ok(options) => options,
        Err(e) if !e.use_stderr() => {
            let _ = e.print();
            return ExitCode::SUCCESS;
        }
        Err(_) => {
            // Never reflect unrecognized positional arguments back into logs.
            let message = "命令或参数无效，请运行 bjut --help";
            if std::env::args_os().any(|v| v == "--json") {
                eprintln!("{}", json!({"code":"INVALID_INPUT","message":message}));
            } else {
                eprintln!("{message}");
            }
            return ExitCode::from(2);
        }
    };
    let display = |value: &Value| {
        if cli.json {
            println!("{value}");
        } else {
            println!("{}", output::report(&cli.command, value));
        }
    };
    match run(&cli).await {
        Ok(value) => {
            display(&value);
            ExitCode::SUCCESS
        }
        Err(e) => {
            if let Some(data) = e.partial {
                display(&data);
            }
            if cli.json {
                eprintln!("{}", json!({"code":e.code,"message":e.message}));
            } else {
                eprintln!("{}  {}", e.code, output::clean(&e.message));
            }
            ExitCode::from(e.exit)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn arguments_never_accept_passwords_or_implicit_storage() {
        <Cli as clap::CommandFactory>::command().debug_assert();
        assert!(Cli::try_parse_from(["bjut", "login", "--password", "example"]).is_err());
        assert!(Cli::try_parse_from(["bjut", "login", "--saved", "--save"]).is_err());
        assert!(matches!(
            Cli::parse_from(["bjut", "login"]).command,
            Command::Login { save: false, .. }
        ));
    }
}
