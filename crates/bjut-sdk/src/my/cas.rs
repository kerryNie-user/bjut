use super::{CAS, unavailable};
use crate::{Error, Result, Value, transport::Channel as Client, transport::selector};
use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::RequestBuilder;
use scraper::Html;
use sm2::{elliptic_curve::common::getrandom::SysRng, pke::EncryptingKey};
use url::Url;

fn verification() -> Error {
    Error::interaction("统一认证需要额外验证，请先在 MY 门户完成验证。")
}

// CAS still serves the execution form on some sessions. The newer form always
// contains a hidden captcha field, even when no challenge is displayed.
pub(super) fn submission(
    client: &Client,
    target: &Url,
    source: &str,
    name: &str,
    password: &str,
) -> Result<RequestBuilder> {
    super::validate_cas(target)?;
    let doc = Html::parse_document(source);
    let form = doc
        .select(&selector("form#loginForm"))
        .next()
        .ok_or_else(unavailable)?;
    let input = |css: &str| {
        form.select(&selector(css))
            .next()
            .and_then(|e| e.attr("value"))
            .filter(|v| !v.is_empty())
    };
    let headers = |url: Url| {
        client
            .post(url)
            .header("origin", CAS)
            .header("referer", target.as_str())
            .header("accept-language", "zh-CN,zh;q=0.9")
    };
    let hidden = |s: &str| {
        s.split(';').any(|p| {
            p.split_whitespace()
                .collect::<String>()
                .eq_ignore_ascii_case("display:none")
        })
    };
    if re!(r#"(?i)["']?captcha["']?\s*:\s*true"#).is_match(source)
        || doc
            .select(&selector("#captchaParent"))
            .any(|el| !hidden(el.attr("style").unwrap_or("")))
        || form.select(&selector("input[name=captcha]")).any(|el| {
            el.attr("type") != Some("hidden")
                && !el
                    .ancestors()
                    .filter_map(scraper::ElementRef::wrap)
                    .any(|p| hidden(p.attr("style").unwrap_or("")))
        })
    {
        return Err(verification());
    }
    if let Some(flow) = input("input[name=flowId]") {
        if form.attr("action") != Some("/login")
            || !form
                .attr("method")
                .is_some_and(|s| s.eq_ignore_ascii_case("post"))
            || input("input[name=loginType]") != Some("username_password")
            || !re!(r"\bvar\s+mfaType\s*=\s*null\s*;").is_match(source)
            || !re!(r"\bvar\s+error\s*=\s*null\s*;").is_match(source)
        {
            return Err(verification());
        }
        let config = source
            .split_once("var ssoConfig = ")
            .and_then(|(_, s)| {
                serde_json::Deserializer::from_str(s)
                    .into_iter::<Value>()
                    .next()?
                    .ok()
            })
            .ok_or_else(unavailable)?;
        let sm2 = &config["sm2"];
        if sm2["enabled"] != true {
            return Err(unavailable());
        }
        let public = STANDARD
            .decode(sm2["publicKey"].as_str().ok_or_else(unavailable)?)
            .map_err(|_| unavailable())?;
        let key = EncryptingKey::from_sec1_bytes(&public).map_err(|_| unavailable())?;
        let cipher = key
            .encrypt(&mut SysRng, password.as_bytes())
            .map_err(|_| unavailable())?;
        // The portal encodes the uncompressed C1C3C2 payload without the SEC1 tag.
        let encoded = STANDARD.encode(cipher.strip_prefix(&[4]).ok_or_else(unavailable)?);
        return Ok(headers(target.join("/login")?).form(&[
            ("username", name),
            ("password", encoded.as_str()),
            ("submit", "登录"),
            ("loginType", "username_password"),
            ("flowId", flow),
            ("pageFrom", "login"),
        ]));
    }
    let exec = input("input[name=execution]").ok_or_else(unavailable)?;
    Ok(headers(target.clone()).form(&[
        ("username", name),
        ("password", password),
        ("submit", "LOGIN"),
        ("type", "username_password"),
        ("execution", exec),
        ("_eventId", "submit"),
    ]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use sm2::{SecretKey, elliptic_curve::Generate, pke::DecryptingKey};

    fn submit(page: &str) -> Result<reqwest::Request> {
        let url = Url::parse_with_params(
            "https://cas.bjut.edu.cn/login",
            [(
                "service",
                "https://my.bjut.edu.cn/common/actionCasLogin?redirect_url=https://my.bjut.edu.cn/",
            )],
        )?;
        Ok(submission(
            &reqwest::Client::new().into(),
            &url,
            page,
            "student",
            "example password",
        )?
        .build()?)
    }

    #[test]
    fn current_form_encrypts_only_for_the_verified_endpoint() {
        let key = SecretKey::generate();
        let public = STANDARD.encode(key.public_key().to_sec1_bytes());
        let source = format!(
            r#"<form action="/login" method="post" id="loginForm">
        <div id="captchaParent" style="display: none;"></div>
        <div style="display:none"><input name="captcha"><input name="flowId" value="test-token">
        <input name="loginType" value="username_password"></div></form>
        <script>var error = null;var mfaType = null;
        var ssoConfig = {{"sm2":{{"enabled":true,"publicKey":"{public}"}}}};</script>"#
        );
        let req = submit(&source).unwrap();
        assert_eq!(req.url().as_str(), "https://cas.bjut.edu.cn/login");
        let fields: std::collections::HashMap<_, _> =
            url::form_urlencoded::parse(req.body().unwrap().as_bytes().unwrap()).collect();
        assert_eq!(fields["flowId"], "test-token");
        let payload = STANDARD.decode(fields["password"].as_bytes()).unwrap();
        let cipher = [&[4u8][..], &payload].concat();
        let decrypt = DecryptingKey::new(key);
        assert_eq!(decrypt.decrypt(&cipher).unwrap(), b"example password");
        for (from, to) in [
            ("display: none;", "display:block"),
            ("mfaType = null", "mfaType = 1"),
            ("enabled\":true", "enabled\":false"),
            ("/login", "https://other.invalid/login"),
            (public.as_str(), ""),
        ] {
            assert!(submit(&source.replace(from, to)).is_err());
        }
    }
    #[test]
    fn older_form_still_requires_interactive_verification_when_prompted() {
        let page = r#"<form id=loginForm><input name=execution value=example></form>"#;
        assert!(submit(page).is_ok());
        for prompt in [
            "<input name=captcha>",
            r#"<script>var flags={"captcha":true}</script>"#,
        ] {
            assert_eq!(
                submit(&page.replace("</form>", prompt)).unwrap_err().code,
                "CAPTCHA_REQUIRED"
            );
        }
    }
}
