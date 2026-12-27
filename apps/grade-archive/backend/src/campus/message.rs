use super::{portal::MAIL, unavailable};
use crate::{
    Error, Result, Value, json,
    transport::{self, number, selector, string, text},
};
use reqwest::Client;
use scraper::{ElementRef, Html};
use std::time::Duration;
use url::Url;

fn api(login: &Url, func: &str) -> Result<Url> {
    let mut url = login.clone();
    url.set_path("/coremail/s/json");
    url.query_pairs_mut().append_pair("func", func);
    Ok(url)
}
async fn post(client: &Client, link: &Url, func: &str, body: Value) -> Result<Value> {
    let response = client
        .post(api(link, func)?)
        .header("content-type", "application/json;charset=UTF-8")
        .header("origin", MAIL)
        .header("referer", format!("{MAIL}/coremail/"))
        .json(&body)
        .send()
        .await?;
    if response.status().as_u16() != 200 {
        return Err(unavailable());
    }
    let value: Value = response.json().await?;
    if value["code"] != "S_OK" {
        return Err(unavailable());
    }
    Ok(value)
}
pub async fn inbox(login: &Url) -> Result<Value> {
    let client = transport::client(10)?.build()?;
    let options = json!({
        "fid": 1, "start": 0, "limit": 20,
        "order": "receivedDate", "desc": true,
        "returnTotal": true, "returnTag": false, "summaryWindowSize": 20
    });
    let data = post(&client, login, "mbox:listMessages", options).await?;
    let mut messages = Vec::new();
    for m in data["var"].as_array().ok_or_else(unavailable)? {
        let id = string(&m["id"]);
        let date = string(&m["receivedDate"]);
        if id.is_empty()
            || id.len() > 256
            || chrono::NaiveDateTime::parse_from_str(&date, "%Y-%m-%d %H:%M:%S").is_err()
        {
            return Err(unavailable());
        }
        let from = ["from", "sender"]
            .iter()
            .map(|k| string(&m[k]))
            .find(|s| !s.is_empty())
            .unwrap_or_else(|| "未知发件人".into());
        let subject = string(&m["subject"]);
        let mut item = json!({"id":id,"from":from,"subject":if subject.is_empty(){"（无主题）"}else{&subject},
            "receivedAt":date.replace(' ',"T")+"+08:00","unread":m["flags"]["read"]!=true});
        let summary = string(&m["summary"]);
        if !summary.is_empty() {
            item["summary"] = summary.chars().take(300).collect::<String>().into()
        }
        messages.push(item);
    }
    Ok(json!({"total":number(&data["total"])?,"messages":messages}))
}
// Render text only, without fetching images or passing executable markup to the client.
fn render(root: ElementRef<'_>, out: &mut String) {
    // Email can contain deeply nested tables. Traverse the DOM without growing the thread stack.
    enum Step<'a> {
        Open(ElementRef<'a>),
        Close(ElementRef<'a>, bool, bool),
        Text(&'a str),
    }
    let mut stack = vec![Step::Open(root)];
    while let Some(step) = stack.pop() {
        let el = match step {
            Step::Text(text) => {
                out.push_str(text);
                continue;
            }
            Step::Close(el, para, block) => {
                close_element(el, para, block, out);
                continue;
            }
            Step::Open(el) => el,
        };
        let tag = el.value().name();
        if matches!(
            tag,
            "head"
                | "script"
                | "style"
                | "noscript"
                | "template"
                | "iframe"
                | "object"
                | "embed"
                | "svg"
                | "form"
                | "link"
        ) || el.attr("hidden").is_some()
            || re!(r"(?i)(^|;)\s*(display\s*:\s*none|visibility\s*:\s*hidden)\b")
                .is_match(el.attr("style").unwrap_or_default())
        {
            continue;
        }
        let para = matches!(
            tag,
            "p" | "blockquote" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "pre"
        );
        let block = matches!(
            tag,
            "div" | "section" | "article" | "ul" | "ol" | "li" | "tr" | "table" | "hr"
        );
        if block || para || tag == "br" {
            out.push('\n')
        }
        if tag == "li" {
            out.push_str("• ")
        }
        if tag == "img" {
            out.push_str(el.attr("alt").unwrap_or_default())
        }
        stack.push(Step::Close(el, para, block));
        for child in el.children().rev() {
            if let Some(value) = child.value().as_text() {
                stack.push(Step::Text(value));
            } else if let Some(element) = ElementRef::wrap(child) {
                stack.push(Step::Open(element));
            }
        }
    }
}
fn close_element(el: ElementRef<'_>, para: bool, block: bool, out: &mut String) {
    let tag = el.value().name();
    if tag == "a"
        && let Some(raw) = el.attr("href").map(str::trim)
        && let Ok(u) = Url::parse(raw)
        && matches!(u.scheme(), "http" | "https")
        && u.username().is_empty()
        && u.password().is_none()
        && !u.query_pairs().any(|(k, _)| k.eq_ignore_ascii_case("sid"))
        && text(el) != raw
    {
        out.push(' ');
        out.push_str(raw);
        out.push(' ')
    }
    if matches!(tag, "td" | "th") {
        out.push('\t')
    }
    if para {
        out.push_str("\n\n")
    } else if block {
        out.push('\n')
    }
}
pub fn plain_text(html: &str) -> String {
    let source = Html::parse_document(html);
    let mut out = String::new();
    if let Some(body) = source.select(&selector("body")).next() {
        render(body, &mut out)
    }
    let out = out
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace('\u{a0}', " ");
    let out = re!(r"[ \t]+\n").replace_all(&out, "\n");
    re!(r"\n{3,}").replace_all(&out, "\n\n").trim().to_string()
}
async fn body(client: &Client, link: &Url, id: &str) -> Result<String> {
    let meta = post(
        client,
        link,
        "mbox:readMessage",
        json!({"id":id,"markRead":false}),
    )
    .await?;
    let parts = &meta["var"];
    let mut found = false;
    for (key, mime) in [("text", "text/plain"), ("html", "text/html")] {
        let p = &parts[key];
        if p.is_null() {
            continue;
        }
        if p["contentType"] != mime || !p["id"].is_u64() {
            return Err(unavailable());
        }
        found = true;
        let mut url = api(link, "mbox:getMessageData")?;
        url.query_pairs_mut()
            .append_pair("mid", id)
            .append_pair("part", &string(&p["id"]));
        let response = client
            .get(url)
            .header("referer", format!("{MAIL}/coremail/"))
            .send()
            .await?;
        if response.status().as_u16() != 200
            || !response
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.split(';').next())
                .is_some_and(|s| s.trim().eq_ignore_ascii_case(mime))
        {
            return Err(unavailable());
        }
        let source = response.text().await?;
        let text = if key == "html" {
            plain_text(&source)
        } else {
            source.replace("\r\n", "\n").replace('\r', "\n")
        };
        if !text.trim().is_empty() {
            return Ok(text);
        }
    }
    if found {
        return Ok(String::new());
    }
    if parts["attachments"]
        .as_array()
        .is_some_and(|v| !v.is_empty())
    {
        return Ok("这封邮件只有附件，请进入邮箱查看。".into());
    }
    Err(unavailable())
}
pub async fn read(link: &Url, id: &str, unread: bool) -> Result<Value> {
    let client = transport::client(16)?.build()?;
    let failure = || {
        Error::new(
            502,
            "CAMPUS_UNAVAILABLE",
            "暂时无法读取完整正文，请重试或进入邮箱查看。",
        )
    };
    let text = tokio::time::timeout(Duration::from_secs(16), body(&client, link, id))
        .await
        .map_err(|_| failure())?
        .map_err(|_| failure())?;
    let mut info = json!({"text":text});
    if unread {
        let ok = post(
            &client,
            link,
            "mbox:readMessage",
            json!({"id":id,"markRead":true}),
        )
        .await
        .is_ok();
        info["readSynced"] = ok.into();
    }
    Ok(info)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Json, Router,
        routing::{get, post as handle_post},
    };
    use std::sync::Arc;
    #[test]
    fn render_html_as_plain_text() {
        let value = plain_text(
            r#"<style>hidden</style><div>邮件正文<br>第二行</div><script>hidden</script>
          <p style="display:none">hidden</p><a href="https://test.invalid/?sid=secret">链接</a>
          <a href="https://test.invalid/help">帮助</a><img src="https://test.invalid/tracker" alt="题图">"#,
        );
        assert!(value.contains("邮件正文\n第二行"));
        assert!(value.contains("https://test.invalid/help"));
        assert!(value.contains("题图"));
        for x in ["hidden", "tracker", "secret"] {
            assert!(!value.contains(x))
        }
    }
    #[test]
    fn deeply_nested_mail_keeps_order_and_skips_hidden_content() {
        let nested = format!(
            "{}正文<span hidden>隐藏</span>结束{}",
            "<span>".repeat(4096),
            "</span>".repeat(4096)
        );
        assert_eq!(plain_text(&nested), "正文结束");
    }
    async fn mock_read(
        unread: bool,
        good_body: bool,
        good_ack: bool,
    ) -> (Result<Value>, Vec<bool>) {
        let log = Arc::new(parking_lot::Mutex::new(Vec::new()));
        let calls = log.clone();
        let router = Router::new().route(
            "/coremail/s/json",
            handle_post(move |Json(v): Json<Value>| {
                let flag = v["markRead"].as_bool().unwrap();
                calls.lock().push(flag);
                async move {
                    let code = if flag && !good_ack { "DENIED" } else { "S_OK" };
                    Json(json!({"code":code,"var":{"text":{"id":1,"contentType":"text/plain"}}}))
                }
            })
            .merge(get(move || async move {
                if good_body {
                    ([("content-type", "text/plain; charset=utf-8")], "通知正文")
                } else {
                    ([("content-type", "text/html")], "登录页面")
                }
            })),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let link = Url::parse(&format!(
            "http://{}/coremail/main.jsp?sid=fixture",
            listener.local_addr().unwrap()
        ))
        .unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let result = read(&link, "demo", unread).await;
        server.abort();
        (result, log.lock().clone())
    }
    #[tokio::test]
    async fn marks_only_successfully_read_messages() {
        let (reply, calls) = mock_read(true, true, true).await;
        assert_eq!(calls, [false, true]);
        assert_eq!(reply.unwrap(), json!({"text":"通知正文","readSynced":true}));
        let (reply, calls) = mock_read(true, false, true).await;
        assert_eq!(calls, [false]);
        assert!(reply.is_err());
        let (reply, calls) = mock_read(false, true, true).await;
        assert_eq!(calls, [false]);
        assert_eq!(reply.unwrap(), json!({"text":"通知正文"}));
        let (reply, calls) = mock_read(true, true, false).await;
        assert_eq!(calls, [false, true]);
        assert_eq!(reply.unwrap()["readSynced"], false);
    }
}
