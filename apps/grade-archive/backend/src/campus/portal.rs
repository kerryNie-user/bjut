mod cas;
use super::{message, unavailable};
use crate::webvpn::Client;
use crate::{
    Error, Result, Value, json, now,
    transport::{number, string},
};
use reqwest::Response;
use url::Url;

use crate::transport::campus::{CAS, MY, Service};
const CALLBACK: &str = "/common/actionCasLogin";
pub use crate::transport::campus::MAIL;
#[derive(Clone)]
pub struct Portal {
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
    let callback = crate::webvpn::service_link(&service).map_err(|_| unavailable())?;
    let mut params = callback.query_pairs();
    let (name, redirect) = params.next().ok_or_else(unavailable)?;
    let home = crate::webvpn::service_link(&redirect).map_err(|_| unavailable())?;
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
pub fn trusted_link(link: &str) -> Result<Url> {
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
impl Portal {
    pub async fn login(app: &crate::App, name: &str, pass: &str) -> Result<Self> {
        // Keep MY and CAS cookies in separate jars; no automatic form redirects.
        let my = Client::campus(app, Service::My, 10).await?;
        let check_sso = || -> Result<()> {
            if my.via_vpn() && app.db.username()? != name {
                return Err(Error::new(
                    409,
                    "WEBVPN_ACCOUNT",
                    "WebVPN 已登录其他账号，请切换为直连后登录 MY",
                ));
            }
            Ok(())
        };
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
            check_sso()?;
            return Ok(Self { my });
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
            check_sso()?;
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
        Ok(Self { my })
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
    pub async fn balance(&self) -> Result<Value> {
        let balance = self.data("get_dr_price").await?["balance"].clone();
        if !balance.is_number() {
            return Err(unavailable());
        }
        Ok(balance)
    }
    async fn mailboxes(&self) -> Result<Vec<Value>> {
        let values = self.data("sel_bind_mailbox_list").await?;
        let mut items = Vec::new();
        for row in values.as_array().ok_or_else(unavailable)? {
            let id = string(&row["id"]);
            let address = string(&row["email"]);
            if id.is_empty() || address.is_empty() {
                return Err(unavailable());
            }
            items.push(json!({"id":id,"address":address,"unread":number(&row["total"])?,"loginurl":row["loginurl"]}));
        }
        Ok(items)
    }
    pub(super) async fn mailbox(&self, id: &str) -> Result<(String, Url)> {
        let row = self
            .mailboxes()
            .await?
            .into_iter()
            .find(|r| r["id"] == id)
            .ok_or_else(unavailable)?;
        let url = trusted_link(&self.my.normalize(string(&row["loginurl"])))?;
        Ok((string(&row["address"]), url))
    }
    pub async fn link(&self, id: &str) -> Result<Url> {
        Ok(self.mailbox(id).await?.1)
    }
    pub(super) async fn browser_link(&self, app: &crate::App, id: &str) -> Result<Url> {
        let link = self.link(id).await?;
        self.mail_client(app).await?.public_link(link)
    }
    pub(super) async fn mail_client(&self, app: &crate::App) -> Result<Client> {
        // MY and the actual mail host can have different reachability.
        Client::campus(app, Service::Mail, 16).await
    }
    pub async fn mail(&self, app: &crate::App) -> Result<Value> {
        let mut boxes = self.mailboxes().await?;
        let mut total = 0;
        for row in &mut boxes {
            total += number(&row["unread"])?;
            let link = row
                .as_object_mut()
                .ok_or_else(unavailable)?
                .remove("loginurl")
                .unwrap_or_default();
            let inbox = match trusted_link(&self.my.normalize(string(&link))) {
                Ok(login) => match self.mail_client(app).await {
                    Ok(client) => message::inbox(&login, client).await,
                    Err(error) => Err(error),
                },
                Err(e) => Err(e),
            };
            match inbox {
                Ok(v) => row["inbox"] = v,
                Err(_) => row["notice"] = "暂时无法读取最近来信，可进入邮箱查看。".into(),
            }
        }
        Ok(json!({"checkedAt":now(),"unread":total,"mailboxes":boxes}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_exact_portal_callback_is_valid_inside_gateway_redirects() {
        let my = "https://webvpn.bjut.edu.cn/https/77726476706e69737468656265737421fdee0f9e2d257c1e7b0c9ce29b5b";
        for base in [MY, my] {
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
