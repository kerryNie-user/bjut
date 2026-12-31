use crate::webvpn::Client;
use crate::{
    Error, Result, Value,
    transport::{attr, selector, string, text},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::{RequestBuilder, Response};
use scraper::{ElementRef, Html};
use url::Url;

#[derive(Clone)]
pub struct Session {
    pub base: Url,
    pub http: Client,
}
const CAPTCHA: &str = "教务系统要求验证码，请先在教务网站完成验证。";
const LOCKED: &str = "教务账号已被暂时锁定，请稍后再试。";
struct Form {
    action: Url,
    fields: Vec<(String, String)>,
    user: String,
    pass: String,
    count: usize,
    plain: bool,
    policy: Option<(u64, f64)>,
}
fn parse_form(source: &str, base: &Url) -> Result<Form> {
    let html = Html::parse_document(source);
    let pw = html
        .select(&selector("form input[type=password][name]"))
        .next()
        .ok_or_else(Error::parse)?;
    let form = pw
        .ancestors()
        .filter_map(ElementRef::wrap)
        .find(|e| e.value().name() == "form")
        .ok_or_else(Error::parse)?;
    let action = base.join(form.attr("action").ok_or_else(Error::parse)?)?;
    if action.origin() != base.origin()
        || !action.username().is_empty()
        || action.password().is_some()
    {
        return Err(Error::parse());
    }
    let user = form
        .select(&selector("input[name=yhm]"))
        .next()
        .or_else(|| form.select(&selector("input[type=text][name]")).next())
        .and_then(|v| v.attr("name"))
        .ok_or_else(Error::parse)?;
    let pass = pw.attr("name").ok_or_else(Error::parse)?;
    let count = form
        .select(&selector("input[name]:not([disabled])"))
        .filter(|v| v.attr("name") == Some(pass))
        .count();
    if user.is_empty() || pass.is_empty() || count == 0 {
        return Err(Error::parse());
    }
    let mut fields = Vec::new();
    for input in form.select(&selector("input[type=hidden][name]")) {
        if let Some(k) = input.attr("name").filter(|k| *k != pass && *k != user) {
            fields.push((
                k.to_string(),
                input.attr("value").unwrap_or_default().into(),
            ));
        }
    }
    let setting = |name: &str| {
        attr(&html, &format!("#{name}"), "value")
            .or_else(|| attr(&html, &format!("input[name={name}]"), "value"))
            .unwrap_or_default()
    };
    let plain = setting("mmsfjm") == "0";
    if plain && (action.scheme() != "https" || action.host_str() != Some("jwglxt.bjut.edu.cn")) {
        return Err(Error::parse());
    }
    let policy = if setting("mmsrddcshkzfs") == "1" {
        let count = setting("yzcskz")
            .parse::<u64>()
            .map_err(|_| Error::parse())?;
        let minutes = setting("dlsbsdsj")
            .parse::<f64>()
            .map_err(|_| Error::parse())?;
        if count == 0 || !minutes.is_finite() || minutes <= 0. {
            return Err(Error::parse());
        }
        Some((count, minutes))
    } else {
        None
    };
    for field in form.select(&selector("input[required]:not([disabled])")) {
        if !["name", "id"]
            .iter()
            .any(|k| re!(r"(?i)yzm|captcha|verifycode").is_match(field.attr(k).unwrap_or_default()))
        {
            continue;
        }
        if !std::iter::once(field)
            .chain(field.ancestors().filter_map(ElementRef::wrap))
            .any(|e| {
                e.attr("hidden").is_some()
                    || e.attr("type") == Some("hidden")
                    || re!(r"(?i)display\s*:\s*none|visibility\s*:\s*hidden")
                        .is_match(e.attr("style").unwrap_or_default())
            })
        {
            return Err(Error::auth(CAPTCHA));
        }
    }
    Ok(Form {
        action,
        fields,
        user: user.into(),
        pass: pass.into(),
        count,
        plain,
        policy,
    })
}
pub(super) fn verify_page(source: &str) -> Result<()> {
    let doc = Html::parse_document(source);
    let hint = doc
        .select(&selector("#tips"))
        .next()
        .map(text)
        .unwrap_or_default();
    let msg = if re!(r"锁定|锁住|冻结|失败次数|尝试次数|次数过多").is_match(&hint)
    {
        LOCKED
    } else if re!(r"(?i)验证码|验证图片|captcha").is_match(&hint) {
        CAPTCHA
    } else if re!(r"(用户名|账号|密码).*(不正确|错误|不存在|不匹配)").is_match(&hint)
    {
        "教务系统明确拒绝了账号或密码，请检查教务账号设置。"
    } else if doc.select(&selector("form")).any(|form| {
        form.select(&selector("input[name=yhm]")).next().is_some()
            && form
                .select(&selector("input[type=password][name=mm]"))
                .next()
                .is_some()
    }) {
        "教务系统未建立登录会话，请稍后重试。"
    } else {
        return Ok(());
    };
    Err(Error::auth(msg))
}
fn encrypt(value: &str, key: &Value) -> Result<String> {
    use rsa::{BigUint, Pkcs1v15Encrypt, RsaPublicKey};
    let decode = |s: &str| -> Result<BigUint> {
        let mut data = string(&key[s]).replace('-', "+").replace('_', "/");
        while !data.len().is_multiple_of(4) {
            data.push('=')
        }
        Ok(BigUint::from_bytes_be(
            &STANDARD.decode(data).map_err(|_| Error::parse())?,
        ))
    };
    let rsa =
        RsaPublicKey::new(decode("modulus")?, decode("exponent")?).map_err(|_| Error::parse())?;
    Ok(STANDARD.encode(
        rsa.encrypt(&mut rand::rngs::OsRng, Pkcs1v15Encrypt, value.as_bytes())
            .map_err(|_| Error::parse())?,
    ))
}
// A WebVPN sign-in can lead straight to the active academic dashboard.
// Do not treat an arbitrary non-login page as a successful sign-in.
fn dashboard_owner(source: &str, name: &str) -> Result<()> {
    let doc = Html::parse_document(source);
    let selector = selector("input#sessionUserKey");
    let mut keys = doc.select(&selector);
    if !name.is_empty()
        && keys.next().and_then(|el| el.attr("value")) == Some(name)
        && keys.next().is_none()
    {
        return Ok(());
    }
    Err(Error::auth("教务登录身份无法核实，请重新登录 WebVPN。"))
}
impl Session {
    pub async fn login(app: &crate::App, base: &str, name: &str, password: &str) -> Result<Self> {
        let base = Url::parse(base)?;
        if base.scheme() != "https" || !base.username().is_empty() || base.password().is_some() {
            return Err(Error::parse());
        }
        let url = base.join("/xtgl/login_slogin.html")?;
        let http = Client::academic(app, name, &base).await?;
        let s = Self { base, http };
        let response = s
            .send(s.http.get(url.clone()))
            .await
            .map_err(|e| s.http.opening_error(e))?;
        let form_url = crate::webvpn::service_link(response.url().as_str())?;
        let page = s.http.normalize(response.text().await?);
        if s.http.via_vpn()
            && form_url.origin() == s.base.origin()
            && form_url.path() == "/xtgl/index_initMenu.html"
        {
            dashboard_owner(&page, name)?;
            return Ok(s);
        }
        let mut form = parse_form(&page, &form_url)?;
        if let Some((threshold, minutes)) = form.policy {
            let payload = s
                .json(
                    s.http
                        .post(s.base.join("/xtgl/login_cxDlxgxx.html")?)
                        .form(&[("yhm", name)]),
                )
                .await?;
            let val = payload.as_str().ok_or_else(Error::parse)?;
            if val == "0" {
                return Err(Error::auth("教务系统未找到该账号，请检查教务账号设置。"));
            }
            let mut parts = val.split('_');
            let count = parts
                .next()
                .unwrap_or_default()
                .parse::<u64>()
                .map_err(|_| Error::parse())?;
            if count >= threshold {
                let last = parts
                    .next()
                    .unwrap_or_default()
                    .parse::<u64>()
                    .map_err(|_| Error::parse())?;
                if (last as f64) + minutes * 60000. > chrono::Utc::now().timestamp_millis() as f64 {
                    return Err(Error::auth(LOCKED));
                }
            }
        }
        let password = if form.plain {
            password.into()
        } else {
            let url = s
                .base
                .join(&format!("/xtgl/login_getPublicKey.html?time={}", millis()))?;
            let key = s.json(s.http.get(url)).await?;
            encrypt(password, &key)?
        };
        form.fields.push((form.user, name.to_owned()));
        for _ in 0..form.count {
            form.fields.push((form.pass.clone(), password.clone()))
        }
        let reply = s.send(s.http.post(form.action).form(&form.fields)).await?;
        verify_page(&reply.text().await?)?;
        Ok(s)
    }
    pub async fn send(&self, builder: RequestBuilder) -> Result<Response> {
        let mut req = builder
            .header("accept", "text/html,application/json;q=0.9,*/*;q=0.8")
            .build()?;
        for _ in 0..10 {
            if req.url().origin() != self.base.origin()
                || !req.url().username().is_empty()
                || req.url().password().is_some()
            {
                return Err(Error::remote());
            }
            let response = self
                .http
                .execute(req.try_clone().ok_or_else(Error::remote)?)
                .await?;
            let code = response.status().as_u16();
            if matches!(code, 301 | 302 | 303 | 307 | 308) {
                let target = req.url().join(
                    response
                        .headers()
                        .get("location")
                        .and_then(|h| h.to_str().ok())
                        .ok_or_else(Error::remote)?,
                )?;
                if code == 303
                    || ((code == 301 || code == 302) && req.method() == reqwest::Method::POST)
                {
                    req = self.http.get(target).build()?;
                } else {
                    *req.url_mut() = target
                }
                continue;
            }
            check_access(code)?;
            if !response.status().is_success() {
                return Err(Error::remote());
            }
            return Ok(response);
        }
        Err(Error::remote())
    }
    pub async fn page(&self, path: &str) -> Result<String> {
        let text = self
            .send(self.http.get(self.base.join(path)?))
            .await?
            .text()
            .await?;
        verify_page(&text)?;
        Ok(text)
    }
    pub async fn json(&self, builder: RequestBuilder) -> Result<Value> {
        let raw = self
            .send(builder.header("accept", "application/json"))
            .await?
            .text()
            .await?;
        match serde_json::from_str(&raw) {
            Ok(value) => Ok(value),
            Err(_) => {
                verify_page(&raw)?;
                Err(Error::parse())
            }
        }
    }
    pub async fn query(&self, path: &str, referer: &str, fields: &[(&str, &str)]) -> Result<Value> {
        let mut req = self
            .http
            .post(self.base.join(path)?)
            .form(fields)
            .header("x-requested-with", "XMLHttpRequest");
        if !referer.is_empty() {
            req = req.header("referer", self.base.join(referer)?.as_str())
        }
        self.json(req).await
    }
}
pub(super) fn check_access(code: u16) -> Result<()> {
    match code {
        429 => Err(Error::new(
            429,
            "JWGL_RATE_LIMITED",
            "教务限制了请求频率，请稍后再试。",
        )),
        401 | 403 => Err(Error::auth(
            "教务拒绝访问，请先到教务网站检查登录状态与权限。",
        )),
        _ => Ok(()),
    }
}
pub fn millis() -> String {
    chrono::Utc::now().timestamp_millis().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn existing_academic_session_must_belong_to_the_saved_student() {
        let dashboard = r#"<input type="hidden" id="sessionUserKey" value="student">"#;
        dashboard_owner(dashboard, "student").unwrap();
        assert!(dashboard_owner(dashboard, "other").is_err());
        assert!(dashboard_owner(&dashboard.repeat(2), "student").is_err());
        assert!(dashboard_owner("<html>student</html>", "student").is_err());
    }
    #[test]
    fn login_refuses_cross_site_submission_and_missing_fields() {
        let base = Url::parse("https://jwglxt.bjut.edu.cn/login").unwrap();
        let html = r#"<form action="/submit"><input name=yhm type=text><input name=mm type=password><input type=hidden name=token value=abc></form>"#;
        let form = parse_form(html, &base).unwrap();
        assert_eq!(form.action.path(), "/submit");
        assert_eq!(form.count, 1);
        assert!(parse_form(&html.replace("/submit", "https://outside.invalid/"), &base).is_err());
        assert!(parse_form(&html.replace("type=password", "type=hidden"), &base).is_err());
    }
}
