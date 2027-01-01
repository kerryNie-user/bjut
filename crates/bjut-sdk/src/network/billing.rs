pub(super) mod plans;
use super::unavailable;
use super::{AccountScope, NetworkSession};
use crate::transport::Channel as Client;
use crate::transport::campus::{BILLING as SITE, Service};
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
pub struct Billing {
    pub balance: Option<f64>,
    pub subscriptions: Option<Vec<Subscription>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub traffic: Option<Traffic>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notice: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Subscription {
    pub name: String,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub price: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub period: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Traffic {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub used: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub available: Option<String>,
}
use crate::{
    Error, Result, Value, json,
    transport::{selector, text},
};
use scraper::{ElementRef, Html};
use std::collections::BTreeMap;
use url::Url;
const LOGIN: &str = "https://jfself.bjut.edu.cn/Self/login/?302=LI";
type Fields = BTreeMap<String, String>;
fn clean(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}
fn label(e: ElementRef<'_>) -> String {
    text(e)
        .chars()
        .filter(|c| !c.is_whitespace() && *c != ':' && *c != '：')
        .collect()
}
fn challenge(html: &Html) -> Result<()> {
    if html
        .select(&selector("#randomDiv:not(.hide)"))
        .next()
        .is_some()
        || html
            .select(&selector("script"))
            .any(|e| re!(r#"\}\)\(['"][^'"\n]*验证码"#).is_match(&text(e)))
    {
        return Err(Error::interaction(
            "校园网自助服务需要验证码，请前往 JFSELF 完成验证。",
        ));
    }
    Ok(())
}
fn authenticated(raw: &str) -> Result<Html> {
    let doc = Html::parse_document(raw);
    if doc
        .select(&selector("form input[name=password]"))
        .next()
        .is_some()
    {
        challenge(&doc)?;
        return Err(Error::auth(
            "校园网自助服务登录未通过，请前往 JFSELF 核对登录状态。",
        ));
    }
    Ok(doc)
}
fn form(raw: &str) -> Result<(String, Fields)> {
    let doc = Html::parse_document(raw);
    challenge(&doc)?;
    let forms = doc.select(&selector("form.v-form")).collect::<Vec<_>>();
    if forms.len() != 1 {
        return Err(unavailable());
    }
    let f = forms[0];
    let path = f.attr("action").unwrap_or_default();
    let path = path.strip_prefix(SITE).unwrap_or(path);
    if !re!(r"(?i)^/Self/login/verify(;jsessionid=[\w-]+)?$").is_match(path)
        || !f
            .attr("method")
            .is_some_and(|x| x.eq_ignore_ascii_case("post"))
    {
        return Err(unavailable());
    }
    let mut fields = Fields::new();
    for el in f.select(&selector("input[name]:not([disabled])")) {
        match el.attr("type").unwrap_or_default() {
            "submit" | "file" | "button" | "reset" => continue,
            "radio" | "checkbox" if el.attr("checked").is_none() => continue,
            _ => (),
        }
        fields.insert(
            el.attr("name").unwrap().into(),
            el.attr("value").unwrap_or_default().into(),
        );
    }
    if !["account", "password", "checkcode"]
        .iter()
        .all(|k| fields.contains_key(*k))
    {
        return Err(unavailable());
    }
    Ok((path.into(), fields))
}
fn plan(name: &str, description: &str, status: &str) -> Value {
    let mut data = json!({"name":name,"status":status});
    let desc = clean(description);
    let desc = desc.trim_end_matches([';', '；']);
    if !desc.is_empty() {
        data["description"] = desc.into()
    }
    if let Some(cap) = re!(r"每月\s*(\d+(?:\.\d+)?)\s*元").captures(desc) {
        data["price"] = format!("{} 元/月", &cap[1]).into()
    } else if re!(r"每月\s*免费").is_match(desc) {
        data["price"] = "免费".into()
    }
    data
}
fn field<'a>(doc: &'a Html, key: &str) -> Option<ElementRef<'a>> {
    let label = doc.select(&selector("label")).find(|e| label(*e) == key)?;
    let row = label
        .ancestors()
        .filter_map(ElementRef::wrap)
        .find(|e| e.value().classes().any(|v| v == "row"))?;
    row.child_elements()
        .last()?
        .child_elements()
        .find(|e| e.value().name() == "span")
}
fn dashboard(raw: &str, user: &str) -> Result<Value> {
    let doc = authenticated(raw)?;
    let metric = |key: &str| {
        doc.select(&selector("dl dd"))
            .find(|e| label(*e) == key)
            .and_then(|el| el.parent().and_then(ElementRef::wrap))
            .and_then(|el| el.child_elements().find(|e| e.value().name() == "dt"))
            .map(|e| clean(&text(e)))
            .unwrap_or_default()
    };
    if field(&doc, "账号").map(text).as_deref() != Some(user) {
        return Err(unavailable());
    }
    let money = re!(r"^([+-]?\d+(?:\.\d+)?)\s*元$")
        .captures(&metric("账户余额"))
        .and_then(|m| m[1].parse::<f64>().ok());
    let mut data = json!({"balance":money,"subscriptions":null});
    let mut usage = vec![];
    for (name, key, tag) in [
        ("used", "已用流量", "已用"),
        ("available", "可用流量", "可用"),
    ] {
        if let Some(m) = re!(r"(?i)^(\d+(?:\.\d+)?)\s*([KMGT]B)$").captures(&metric(key)) {
            let count = format!("{} {}", &m[1], m[2].to_uppercase());
            usage.push(format!("{tag} {count}"));
            data["traffic"][name] = count.into();
        }
    }
    if let Some(f) = field(&doc, "套餐") {
        let description = f.select(&selector("small")).map(text).collect::<String>();
        let name = clean(&text(f).replace(&description, ""));
        if matches!(name.as_str(), "无" | "暂无套餐" | "未订购") {
            data["subscriptions"] = json!([])
        } else if !name.is_empty() && name != "--" {
            let mut current = plan(&name, &description, "生效中");
            if let Some(p) = field(&doc, "计费周期")
                .map(|e| clean(&text(e)))
                .filter(|s| !s.is_empty())
            {
                current["period"] = p.into()
            }
            if !usage.is_empty() {
                current["usage"] = usage.join(" · ").into()
            }
            data["subscriptions"] = json!([current]);
        }
    }
    Ok(data)
}
fn reservation(raw: &str) -> Result<Option<Value>> {
    let doc = authenticated(raw)?;
    let heading = doc
        .select(&selector(".alert strong"))
        .find(|e| label(*e) == "当前已预约套餐");
    if heading.is_none()
        && doc.select(&selector("h2")).next().map(text).as_deref() == Some("预约套餐")
        && doc.select(&selector(".pick-card-title")).next().is_some()
        && !text(doc.root_element()).contains("您已预约")
    {
        return Ok(None);
    }
    let message = heading
        .and_then(|e| e.next_siblings().find_map(ElementRef::wrap))
        .map(text)
        .unwrap_or_default();
    let msg = clean(&message);
    let m = re!(r"^您已预约\s*(\d{4}-\d{2}-\d{2})\s*使用新套餐[：:]\s*(.+)$")
        .captures(&msg)
        .ok_or_else(unavailable)?;
    let (name, desc) = m[2].split_once(" - ").unwrap_or((&m[2], ""));
    let mut result = plan(name, desc, "已预约");
    result["period"] = format!("{} 起生效", &m[1]).into();
    Ok(Some(result))
}
async fn request(c: &Client, mut url: Url, mut fields: Option<Fields>) -> Result<String> {
    for _ in 0..10 {
        if url.origin().ascii_serialization() != SITE
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err(unavailable());
        }
        let path = re!(r"(?i);jsessionid=[\w-]+$").replace(url.path(), "");
        let req = if let Some(params) = fields.take() {
            if path != "/Self/login/verify" {
                return Err(unavailable());
            }
            c.post(url.clone())
                .header("origin", SITE)
                .header("referer", LOGIN)
                .form(&params)
        } else {
            if !re!(r"^/Self/(login|login/randomCode|dashboard|service/package)/?$").is_match(&path)
            {
                return Err(unavailable());
            }
            c.get(url.clone()).header("referer", LOGIN)
        };
        let reply = c
            .send(req.header("accept-language", "zh-CN,zh;q=0.9"))
            .await?;
        if reply.status().is_success() {
            return Ok(c.normalize(reply.text().await?));
        }
        if reply.status().is_server_error() {
            return Err(Error::new(
                502,
                "CAMPUS_UNAVAILABLE",
                "校园网自助服务暂时不可用，请稍后刷新。",
            ));
        }
        if !matches!(reply.status().as_u16(), 301..=303) {
            return Err(unavailable());
        }
        url = url.join(
            reply
                .headers()
                .get("location")
                .and_then(|x| x.to_str().ok())
                .ok_or_else(unavailable)?,
        )?;
    }
    Err(unavailable())
}
pub(super) async fn login(
    sdk: &crate::BjutClient,
    name: &str,
    password: &str,
    scope: &AccountScope,
) -> Result<(Client, Value)> {
    let c = sdk.channel(Service::Billing, None, 15).await?;
    let login = Url::parse(LOGIN)?;
    let page = request(&c, login.clone(), None)
        .await
        .map_err(|e| c.opening_error(e))?;
    // The gateway can already have an authenticated dashboard. It must
    // match the account before we reuse it, including for device queries.
    if c.via_vpn()
        && Html::parse_document(&page)
            .select(&selector("form.v-form"))
            .next()
            .is_none()
    {
        let result = dashboard(&page, name)?;
        return Ok((c, result));
    }
    let (path, mut fields) = form(&page)?;
    // Official page initializes this cookie even when the challenge is hidden.
    request(
        &c,
        login.join(&format!(
            "/Self/login/randomCode?t={}",
            rand::random::<f64>()
        ))?,
        None,
    )
    .await?;
    scope.check()?;
    fields.insert("account".into(), name.into());
    fields.insert("password".into(), password.into());
    let result = dashboard(&request(&c, login.join(&path)?, Some(fields)).await?, name)?;
    Ok((c, result))
}

impl NetworkSession {
    /// The first call consumes the verified login dashboard. Later calls refresh it.
    pub async fn billing(&self) -> Result<Billing> {
        self.scope.check()?;
        self.http.check_current()?;
        let c = &self.http;
        let cached = self.dashboard.lock().take();
        let mut result = match cached {
            Some(v) => v,
            None => dashboard(
                &request(
                    c,
                    Url::parse("https://jfself.bjut.edu.cn/Self/dashboard")?,
                    None,
                )
                .await?,
                &self.owner,
            )?,
        };
        if let Some(subs) = result["subscriptions"].as_array_mut() {
            match plans::page(c).await.and_then(|v| reservation(&v)) {
                Ok(Some(plan)) => subs.push(plan),
                Ok(None) => (),
                Err(_) => {
                    if subs.is_empty() {
                        result["subscriptions"] = Value::Null
                    }
                    result["notice"] = "暂时无法读取预约套餐，请稍后刷新。".into()
                }
            }
        } else {
            result["notice"] = "暂时无法读取当前套餐，请前往 JFSELF 查看。".into()
        }
        if result["balance"].is_null()
            && result["traffic"].is_null()
            && result["subscriptions"].is_null()
        {
            return Err(unavailable());
        }
        self.scope.check()?;
        self.http.check_current()?;
        serde_json::from_value(result).map_err(|_| unavailable())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dashboard_accepts_only_matching_accounts_and_parses_usage() {
        let html = r#"<div class="row"><label>账号：</label><div><span>demo</span></div></div>
          <dl><dt>-0.50 元</dt><dd>账户余额</dd></dl>
          <dl><dt>3.5gb</dt><dd>已用流量</dd></dl><dl><dt>16 GB</dt><dd>可用流量</dd></dl>
          <div class="row"><label>套餐</label><div><span>示例套餐<small>每月10元；</small></span></div></div>"#;
        assert!(dashboard(html, "other").is_err());
        let v = dashboard(html, "demo").unwrap();
        assert_eq!(v["balance"], -0.5);
        assert_eq!(v["traffic"]["used"], "3.5 GB");
        assert_eq!(v["subscriptions"][0]["price"], "10 元/月");
        assert!(authenticated("<form><input name=password></form>").is_err());
    }
}
