use super::{message, unavailable};
use crate::{
    Error, Result, Value, json, now,
    transport::{client, number, selector, string},
};
use reqwest::{Client, Response};
use scraper::Html;
use url::Url;

const MY: &str = "https://my.bjut.edu.cn";
const CAS: &str = "https://cas.bjut.edu.cn";
const CALLBACK: &str = "/common/actionCasLogin";
pub const MAIL: &str = "https://mail.bjut.edu.cn";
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
fn execution(source: &str) -> Result<String> {
    let doc = Html::parse_document(source);
    if re!(r#"["']?captcha["']?\s*:\s*true"#).is_match(source)
        || doc
            .select(&selector("#loginForm input[name=captcha]"))
            .next()
            .is_some()
    {
        return Err(Error::auth("统一认证需要验证码，请先在 MY 门户完成验证。"));
    }
    doc.select(&selector("#loginForm input[name=execution]"))
        .next()
        .and_then(|e| e.attr("value"))
        .filter(|v| !v.is_empty())
        .map(str::to_string)
        .ok_or_else(unavailable)
}
fn validate_cas(target: &Url) -> Result<()> {
    if !at(target, CAS)
        || target.path() != "/login"
        || !target
            .query_pairs()
            .any(|(k, v)| k == "service" && v == format!("{MY}{CALLBACK}?redirect_url={MY}/"))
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
    pub async fn login(name: &str, pass: &str) -> Result<Self> {
        // Keep MY and CAS cookies in separate jars; no automatic form redirects.
        let my = client(10)?.cookie_store(true).build()?;
        let cas = client(10)?.cookie_store(true).build()?;
        let entry = Url::parse_with_params(
            &format!("{MY}{CALLBACK}"),
            [("redirect_url", format!("{MY}/"))],
        )?;
        let target = next(
            &my.get(entry)
                .header("accept-language", "zh-CN,zh;q=0.9")
                .send()
                .await?,
        )?;
        validate_cas(&target)?;
        let page = cas
            .get(target.clone())
            .header("accept-language", "zh-CN,zh;q=0.9")
            .send()
            .await?
            .error_for_status()?
            .text()
            .await?;
        let exec = execution(&page)?;
        let result = cas
            .post(target.clone())
            .header("origin", CAS)
            .header("referer", target.as_str())
            .header("accept-language", "zh-CN,zh;q=0.9")
            .form(&[
                ("username", name),
                ("password", pass),
                ("submit", "LOGIN"),
                ("type", "username_password"),
                ("execution", &exec),
                ("_eventId", "submit"),
            ])
            .send()
            .await?;
        if result.status().is_server_error() {
            return Err(unavailable());
        }
        if result.status().as_u16() != 302 {
            return Err(Error::auth(
                "统一认证未通过，请检查教务凭据或前往 MY 门户完成验证。",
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
        let final_url = next(&my.get(callback).send().await?)?;
        if !at(&final_url, MY) {
            return Err(unavailable());
        }
        Ok(Self { my })
    }
    async fn data(&self, path: &str) -> Result<Value> {
        let mut result: Value = self
            .my
            .get(format!("{MY}/site/{path}"))
            .header("x-requested-with", "XMLHttpRequest")
            .header("referer", format!("{MY}/page/site/index"))
            .header("accept-language", "zh-CN,zh;q=0.9")
            .send()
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
    pub async fn link(&self, id: &str) -> Result<Url> {
        let row = self
            .mailboxes()
            .await?
            .into_iter()
            .find(|r| r["id"] == id)
            .ok_or_else(unavailable)?;
        trusted_link(&string(&row["loginurl"]))
    }
    pub async fn mail(&self) -> Result<Value> {
        let mut boxes = self.mailboxes().await?;
        let mut total = 0;
        for row in &mut boxes {
            total += number(&row["unread"])?;
            let link = row
                .as_object_mut()
                .ok_or_else(unavailable)?
                .remove("loginurl")
                .unwrap_or_default();
            let inbox = match trusted_link(&string(&link)) {
                Ok(login) => message::inbox(&login).await,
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
