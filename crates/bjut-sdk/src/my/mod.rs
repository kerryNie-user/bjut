//! MY and CAS. A mail account gets its own verified link and transport.
mod cas;
pub mod mail;
use crate::{BjutClient, Credentials, transport::Channel as Client};
use mail::{Mailbox, MailboxInfo};

use crate::{
    Error, Result, Value,
    transport::{number, string},
};
use reqwest::Response;
use url::Url;

use crate::transport::campus::{CAS, MY, Service};
const CALLBACK: &str = "/common/actionCasLogin";
use crate::transport::campus::MAIL;

fn unavailable() -> Error {
    Error::new(
        502,
        "CAMPUS_UNAVAILABLE",
        "校园服务暂时不可用，请确认校园网连接后刷新。",
    )
}

pub struct My<'a>(pub(crate) &'a BjutClient);
impl My<'_> {
    pub async fn login(&self, credentials: Credentials<'_>) -> Result<MySession> {
        MySession::login(self.0, credentials.validate()?).await
    }
}
fn service_link(value: &str) -> Result<Url> {
    #[cfg(feature = "webvpn")]
    {
        crate::webvpn::service_link(value)
    }
    #[cfg(not(feature = "webvpn"))]
    {
        Ok(Url::parse(value)?)
    }
}

#[derive(Clone)]
pub struct MySession {
    sdk: BjutClient,
    owner: String,
    my: Client,
}
fn at(target: &Url, origin: &str) -> bool {
    target.origin().ascii_serialization() == origin
        && target.username().is_empty()
        && target.password().is_none()
}
fn next(r: &Response) -> Result<Url> {
    if r.status().as_u16() != 302 {
        return Err(unavailable());
    }
    let loc = r
        .headers()
        .get("location")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(unavailable)?;
    r.url().join(loc).map_err(|_| unavailable())
}
fn validate_cas(target: &Url) -> Result<()> {
    if !at(target, CAS) || target.path() != "/login" || target.fragment().is_some() {
        return Err(unavailable());
    }
    let mut services = target.query_pairs().filter(|(key, _)| key == "service");
    let (_, service) = services.next().ok_or_else(unavailable)?;
    let callback = service_link(&service).map_err(|_| unavailable())?;
    let mut params = callback.query_pairs();
    let (name, redirect) = params.next().ok_or_else(unavailable)?;
    let home = service_link(&redirect).map_err(|_| unavailable())?;
    if services.next().is_some()
        || !at(&callback, MY)
        || callback.path() != CALLBACK
        || callback.fragment().is_some()
        || name != "redirect_url"
        || params.next().is_some()
        || home.as_str() != format!("{MY}/")
    {
        return Err(unavailable());
    }
    Ok(())
}
fn trusted_link(link: &str) -> Result<Url> {
    let invalid = || {
        Error::new(
            502,
            "CAMPUS_UNAVAILABLE",
            "MY 未返回有效的邮箱入口，请到门户检查绑定状态。",
        )
    };
    let url = Url::parse(link).map_err(|_| invalid())?;
    if !at(&url, MAIL)
        || url.path() != "/coremail/main.jsp"
        || url.fragment().is_some()
        || url.query_pairs().count() != 1
        || !url.query_pairs().any(|(k, v)| k == "sid" && !v.is_empty())
    {
        return Err(invalid());
    }
    Ok(url)
}
impl MySession {
    async fn login(sdk: &BjutClient, credentials: Credentials<'_>) -> Result<Self> {
        let Credentials {
            username: name,
            password: pass,
        } = credentials;
        let my = sdk.channel(Service::My, Some(name), 10).await?;
        let entry = Url::parse_with_params(
            &format!("{MY}{CALLBACK}"),
            [("redirect_url", format!("{MY}/"))],
        )?;
        let first = my
            .send(my.get(entry).header("accept-language", "zh-CN,zh;q=0.9"))
            .await
            .map_err(|e| my.opening_error(e))?;
        let target = next(&first)?;
        if my.via_vpn() && at(&target, MY) && target.path().starts_with("/page/") {
            return Ok(Self {
                my,
                sdk: sdk.clone(),
                owner: name.to_string(),
            });
        }
        validate_cas(&target)?;
        let cas = my.for_cas()?;
        let response = cas
            .send(
                cas.get(target.clone())
                    .header("accept-language", "zh-CN,zh;q=0.9"),
            )
            .await?;
        let result = if response.status().as_u16() == 302 {
            response
        } else {
            let page = cas.normalize(response.error_for_status()?.text().await?);
            cas.send(cas::submission(&cas, &target, &page, name, pass)?)
                .await?
        };
        if result.status().is_server_error() {
            return Err(unavailable());
        }
        if result.status().as_u16() != 302 {
            return Err(Error::auth(
                "统一认证未通过，请检查 MY 账号和密码或前往 MY 门户完成验证。",
            ));
        }
        let callback = next(&result)?;
        if !at(&callback, MY)
            || callback.path() != CALLBACK
            || !callback
                .query_pairs()
                .any(|(k, v)| k == "ticket" && !v.is_empty())
        {
            return Err(Error::auth("请先在 MY 门户完成统一身份认证。"));
        }
        let final_url = next(&my.send(my.get(callback)).await?)?;
        if !at(&final_url, MY) {
            return Err(unavailable());
        }
        Ok(Self {
            my,
            sdk: sdk.clone(),
            owner: name.to_string(),
        })
    }
    async fn data(&self, path: &str) -> Result<Value> {
        let mut result: Value = self
            .my
            .send(
                self.my
                    .get(format!("{MY}/site/{path}"))
                    .header("x-requested-with", "XMLHttpRequest")
                    .header("referer", format!("{MY}/page/site/index"))
                    .header("accept-language", "zh-CN,zh;q=0.9"),
            )
            .await?
            .error_for_status()?
            .json()
            .await?;
        if result["e"] != 0 || result["d"].is_null() {
            return Err(unavailable());
        }
        Ok(result["d"].take())
    }
    pub async fn balance(&self) -> Result<serde_json::Number> {
        self.data("get_dr_price").await?["balance"]
            .as_number()
            .cloned()
            .ok_or_else(unavailable)
    }
    async fn bindings(&self) -> Result<Vec<Binding>> {
        let values = self.data("sel_bind_mailbox_list").await?;
        let mut result = Vec::new();
        for row in values.as_array().ok_or_else(unavailable)? {
            let id = string(&row["id"]);
            let address = string(&row["email"]);
            if id.is_empty() || address.is_empty() {
                return Err(unavailable());
            }
            let info = MailboxInfo {
                id,
                address,
                unread: number(&row["total"])?,
            };
            result.push(Binding {
                info,
                link: self.my.normalize(string(&row["loginurl"])),
            });
        }
        Ok(result)
    }
    pub async fn mailboxes(&self) -> Result<Vec<MailboxInfo>> {
        Ok(self.bindings().await?.into_iter().map(|b| b.info).collect())
    }
    async fn connect(&self, binding: Binding) -> Result<Mailbox> {
        self.my.check_current()?;
        let link = trusted_link(&binding.link)?;
        let client = self
            .sdk
            .channel(Service::Mail, Some(&self.owner), 16)
            .await?;
        self.my.check_current()?;
        Ok(Mailbox::from_binding(binding.info, link, client))
    }
    /// Open a mailbox by its ID from MY. Raw session links are never accepted.
    pub async fn mail(&self, id: &str) -> Result<Mailbox> {
        let binding = self
            .bindings()
            .await?
            .into_iter()
            .find(|r| r.info.id == id)
            .ok_or_else(unavailable)?;
        self.connect(binding).await
    }
    /// One failure must not hide the other mailboxes.
    pub async fn inbox(&self) -> Result<Vec<Inbox>> {
        let mut boxes = Vec::new();
        for binding in self.bindings().await? {
            let info = binding.info.clone();
            let inbox = async { self.connect(binding).await?.inbox(0).await }.await;
            boxes.push(Inbox { info, inbox });
        }
        Ok(boxes)
    }
}
struct Binding {
    info: MailboxInfo,
    link: String,
}

pub struct Inbox {
    pub info: MailboxInfo,
    pub inbox: Result<mail::Page>,
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_bound_mail_origin_and_one_session_id_are_accepted() {
        assert!(trusted_link("https://mail.bjut.edu.cn/coremail/main.jsp?sid=test").is_ok());
        for invalid in [
            "https://other.invalid/coremail/main.jsp?sid=x",
            "https://mail.bjut.edu.cn/coremail/main.jsp?sid=x&extra=1",
            "https://mail.bjut.edu.cn/coremail/main.jsp?sid=x&sid=y",
            "https://user@mail.bjut.edu.cn/coremail/main.jsp?sid=x",
        ] {
            assert!(trusted_link(invalid).is_err());
        }
    }

    #[test]
    fn only_the_exact_portal_callback_is_valid_inside_gateway_redirects() {
        #[cfg(feature = "webvpn")]
        let my = "https://webvpn.bjut.edu.cn/https/77726476706e69737468656265737421fdee0f9e2d257c1e7b0c9ce29b5b";
        for base in [
            MY,
            #[cfg(feature = "webvpn")]
            my,
        ] {
            let service = format!("{base}{CALLBACK}?redirect_url={base}/");
            let login = |service: &str| {
                Url::parse_with_params(&format!("{CAS}/login"), [("service", service)]).unwrap()
            };
            assert!(validate_cas(&login(&service)).is_ok());
            for invalid in [
                format!("{service}&extra=x"),
                format!("{service}other"),
                service.replace("redirect_url=", "redirect_url=https://other.invalid/"),
            ] {
                assert!(validate_cas(&login(&invalid)).is_err());
            }
            let mut repeated = login(&service);
            repeated
                .query_pairs_mut()
                .append_pair("service", "https://other.invalid/");
            assert!(validate_cas(&repeated).is_err());
        }
    }
}
