use super::{Cli, Command, Failure, Result, Service};
use std::io::{self, BufRead, IsTerminal, Read};
use zeroize::Zeroizing;

pub struct Identity {
    pub username: Zeroizing<String>,
    pub secret: Zeroizing<String>,
    #[cfg(feature = "desktop-profile")]
    pub selection: Option<bjut_profile::Selection>,
}

fn storage_error() -> Failure {
    Failure::new(
        3,
        "CREDENTIAL_STORE_ERROR",
        "无法访问独立 CLI 凭据。请检查系统钥匙串或改用交互输入",
    )
}

#[cfg(any(target_os = "macos", windows))]
fn entry(service: Service, user: &str) -> Result<keyring::Entry> {
    let name = format!("cn.bjut.cli.{}", service.id());
    keyring::Entry::new(&name, user).map_err(|_| storage_error())
}

fn saved(service: Service, user: &str) -> Result<String> {
    #[cfg(any(target_os = "macos", windows))]
    {
        entry(service, user)?
            .get_password()
            .map_err(|_| storage_error())
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (service, user);
        Err(storage_error())
    }
}

fn invalid() -> Failure {
    Failure::new(2, "INVALID_INPUT", "凭据输入为空、过长或格式无效")
}

fn line(input: &mut impl BufRead) -> Result<Zeroizing<String>> {
    let mut value = Zeroizing::new(String::new());
    input
        .take(8194)
        .read_line(&mut value)
        .map_err(|_| invalid())?;
    if value.ends_with('\n') {
        value.pop();
        if value.ends_with('\r') {
            value.pop();
        }
    }
    if value.is_empty() || value.len() > 8192 || value.contains(['\r', '\n', '\0']) {
        return Err(invalid());
    }
    Ok(value)
}

pub fn hidden(prompt: &str) -> Result<Zeroizing<String>> {
    if !io::stdin().is_terminal() {
        return Err(Failure::new(
            3,
            "NEEDS_INTERACTION",
            "需要交互终端，脚本可使用 --credentials-stdin",
        ));
    }
    let value = Zeroizing::new(rpassword::prompt_password(prompt).map_err(|_| invalid())?);
    if value.is_empty() || value.len() > 8192 || value.contains(['\r', '\n', '\0']) {
        return Err(invalid());
    }
    Ok(value)
}

#[cfg(feature = "desktop-profile")]
fn vault(service: Service) -> bjut_profile::Vault {
    use bjut_profile::Vault;
    match service {
        Service::Jwglxt => Vault::Academic,
        Service::My => Vault::My,
        Service::Network => Vault::Network,
        Service::Learning => Vault::Learning,
        Service::Webvpn => Vault::WebVpn,
    }
}

#[cfg(feature = "desktop-profile")]
impl From<bjut_profile::Error> for Failure {
    fn from(error: bjut_profile::Error) -> Self {
        match error {
            bjut_profile::Error::Changed => {
                Self::new(3, "ACCOUNT_CHANGED", "桌面账号已切换，本次操作已停止")
            }
            _ => Self::new(
                3,
                "CREDENTIAL_STORE_ERROR",
                "无法读取桌面账号，请检查 BJUT 设置并解锁系统凭据库",
            ),
        }
    }
}

#[cfg(feature = "desktop-profile")]
pub fn selected(service: Service) -> Result<bool> {
    Ok(bjut_profile::Profile::current()
        .selection(vault(service))?
        .is_some())
}

impl Identity {
    pub async fn resolve(cli: &Cli, service: Service) -> Result<Self> {
        // A pipe may be an unattended script. Only an interactive shell can
        // implicitly select the desktop account. Automation opts in explicitly.
        if (cli.desktop || io::stdin().is_terminal())
            && !cli.manual
            && !cli.credentials_stdin
            && !cli.saved
            && !matches!(cli.command, Command::Login { save: true, .. })
        {
            #[cfg(feature = "desktop-profile")]
            if let Some(selection) = bjut_profile::Profile::current().selection(vault(service))? {
                let login = selection.read().await?;
                return Ok(Self {
                    username: login.username,
                    secret: login.secret,
                    selection: Some(selection),
                });
            }
            if cli.desktop {
                return Err(Failure::new(
                    3,
                    "NO_DESKTOP_ACCOUNT",
                    "未找到此服务的桌面账号，请先在 BJUT 设置中登录",
                ));
            }
        }
        Self::read(service, cli.credentials_stdin, cli.saved)
    }

    pub fn check_current(&self) -> Result<()> {
        #[cfg(feature = "desktop-profile")]
        if let Some(selection) = &self.selection {
            selection.check_current()?;
        }
        Ok(())
    }

    pub fn credentials(&self) -> bjut_sdk::Credentials<'_> {
        bjut_sdk::Credentials::new(&self.username, &self.secret)
    }

    pub fn read(service: Service, piped: bool, stored: bool) -> Result<Self> {
        if piped && io::stdin().is_terminal() {
            return Err(Failure::new(
                2,
                "INVALID_INPUT",
                "终端输入请去掉 --credentials-stdin，避免显示凭据",
            ));
        }
        let username = if piped {
            line(&mut io::stdin().lock())?
        } else {
            hidden("账号（隐藏输入） ")?
        };
        if username.trim().is_empty()
            || username.len() > 256
            || username.chars().any(char::is_control)
        {
            return Err(invalid());
        }
        let secret = if stored {
            Zeroizing::new(saved(service, &username)?)
        } else if piped {
            line(&mut io::stdin().lock())?
        } else if service == Service::Webvpn {
            ticket(false, &username)?
        } else {
            hidden("密码 ")?
        };
        Ok(Self {
            username,
            secret,
            #[cfg(feature = "desktop-profile")]
            selection: None,
        })
    }

    pub fn save(&self, service: Service) -> Result<()> {
        #[cfg(any(target_os = "macos", windows))]
        {
            entry(service, &self.username)?
                .set_password(&self.secret)
                .map_err(|_| storage_error())
        }
        #[cfg(not(any(target_os = "macos", windows)))]
        {
            let _ = service;
            Err(storage_error())
        }
    }
}

pub fn ticket(stored: bool, owner: &str) -> Result<Zeroizing<String>> {
    if stored {
        return saved(Service::Webvpn, owner).map(Zeroizing::new);
    }
    let login = bjut_sdk::webvpn::WebVpn.begin();
    hidden(&format!(
        "请在浏览器完成 {} 登录，输入当前账号的 WebVPN 票据（隐藏输入） ",
        login.origin
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stdin_preserves_significant_whitespace_and_rejects_truncation() {
        let mut source = &b"demo\r\n  spaced  \n"[..];
        assert_eq!(line(&mut source).unwrap().as_str(), "demo");
        assert_eq!(line(&mut source).unwrap().as_str(), "  spaced  ");
        assert!(line(&mut source).is_err());
        assert!(line(&mut &vec![b'x'; 9000][..]).is_err());
    }
}
