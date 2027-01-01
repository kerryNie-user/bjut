use super::{portal::MAIL, unavailable};
use crate::webvpn::Client;
use crate::{
    Error, Result, Value, json,
    transport::{number, selector, string, text},
};
use scraper::{ElementRef, Html};
use std::time::Duration;
use url::Url;

pub(super) const PAGE_SIZE: u32 = 20;
pub(super) fn valid_offset(start: u32) -> bool {
    start > 0 && start <= i32::MAX as u32 - PAGE_SIZE
}

fn api(login: &Url, func: &str) -> Result<Url> {
    let mut url = login.clone();
    url.set_path("/coremail/s/json");
    url.query_pairs_mut().append_pair("func", func);
    Ok(url)
}
async fn post(client: &Client, link: &Url, func: &str, body: Value) -> Result<Value> {
    let response = client
        .send(
            client
                .post(api(link, func)?)
                .header("content-type", "application/json;charset=UTF-8")
                .header("origin", MAIL)
                .header("referer", format!("{MAIL}/coremail/"))
                .json(&body),
        )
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
// Copy only the recipient fields used by reply / reply-all. Never return
// the raw message headers, Bcc, authentication URLs or session data.
fn recipients(target: &mut Value, raw: &Value) {
    for (field, aliases) in [
        ("to", &["to", "To"][..]),
        ("cc", &["cc", "Cc"][..]),
        (
            "replyTo",
            &["replyTo", "reply-to", "Reply-To", "replyto"][..],
        ),
    ] {
        let values = [raw, &raw["headers"], &raw["header"], &raw["attrs"]]
            .into_iter()
            .flat_map(|source| aliases.iter().map(move |key| &source[*key]))
            .find_map(|list| {
                let addresses = list
                    .as_array()
                    .map_or(std::slice::from_ref(list), Vec::as_slice)
                    .iter()
                    .filter_map(|v| {
                        v.as_str()
                            .or_else(|| v["address"].as_str())
                            .or_else(|| v["email"].as_str())
                    })
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && s.len() <= 8192 && !s.contains(['\r', '\n', '\0']))
                    .take(128)
                    .collect::<Vec<_>>();
                (!addresses.is_empty()).then_some(addresses)
            });
        if let Some(values) = values {
            target[field] = json!(values)
        }
    }
}
pub async fn inbox(login: &Url, client: Client) -> Result<Value> {
    folder(login, &client, false, 0).await
}
pub(super) async fn folder(login: &Url, client: &Client, sent: bool, start: u32) -> Result<Value> {
    let options = json!({
        "fid": if sent {3} else {1}, "start": start, "limit": PAGE_SIZE,
        "order": "receivedDate", "desc": true,
        "returnTotal": true, "returnTag": false, "summaryWindowSize": 20
    });
    let data = post(client, login, "mbox:listMessages", options).await?;
    let mut messages = Vec::new();
    for m in data["var"].as_array().ok_or_else(unavailable)? {
        let id = string(&m["id"]);
        let date = if sent && m["sentDate"].is_string() {
            string(&m["sentDate"])
        } else {
            string(&m["receivedDate"])
        };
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
            "receivedAt":date.replace(' ',"T")+"+08:00","unread":!sent && m["flags"]["read"]!=true});
        recipients(&mut item, m);
        if start > 0 {
            item["pageStart"] = start.into();
        }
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
        Open(ElementRef<'a>, bool),
        Close(ElementRef<'a>, bool),
        Text(&'a str, bool),
    }
    let mut stack = vec![Step::Open(root, false)];
    while let Some(step) = stack.pop() {
        let (el, preserve) = match step {
            Step::Text(text, preserve) => {
                if preserve {
                    out.push_str(text);
                } else {
                    // HTML 源码的缩进和换行不是正文换行。
                    for ch in text.chars() {
                        if ch.is_ascii_whitespace() {
                            if !out.is_empty() && !out.ends_with([' ', '\n', '\t']) {
                                out.push(' ')
                            }
                        } else {
                            out.push(ch)
                        }
                    }
                }
                continue;
            }
            Step::Close(el, block) => {
                close_element(el, block, out);
                continue;
            }
            Step::Open(el, preserve) => (el, preserve),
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
        let preserve = preserve
            || tag == "pre"
            || re!(r"(?i)(^|;)\s*white-space\s*:\s*(?:pre|pre-wrap|break-spaces)\b")
                .is_match(el.attr("style").unwrap_or_default());
        let block = matches!(
            tag,
            "p" | "blockquote"
                | "h1"
                | "h2"
                | "h3"
                | "h4"
                | "h5"
                | "h6"
                | "pre"
                | "div"
                | "section"
                | "article"
                | "ul"
                | "ol"
                | "li"
                | "tr"
                | "table"
                | "hr"
        );
        if tag == "br" || (block && !out.is_empty() && !out.ends_with('\n')) {
            out.push('\n')
        }
        if tag == "li" {
            out.push_str("• ")
        }
        if tag == "img" {
            out.push_str(el.attr("alt").unwrap_or_default())
        }
        stack.push(Step::Close(el, block));
        for child in el.children().rev() {
            if let Some(value) = child.value().as_text() {
                stack.push(Step::Text(value, preserve));
            } else if let Some(element) = ElementRef::wrap(child) {
                stack.push(Step::Open(element, preserve));
            }
        }
    }
}
fn close_element(el: ElementRef<'_>, block: bool, out: &mut String) {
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
    if block && !out.ends_with('\n') {
        out.push('\n')
    }
}
pub fn plain_text(html: &str) -> String {
    let source = Html::parse_document(html);
    let mut out = String::new();
    if let Some(body) = source.select(&selector("body")).next() {
        render(body, &mut out)
    }
    clean_lines(&out.replace('\u{a0}', " "), false)
}

// 部分邮件客户端把 HTML 转成 text/plain 时给每一行都插入固定数量的空行。
// 只消除重复出现的间隔。普通邮件保留原段落和行首缩进，过长的段间空白缩成一行。
fn clean_lines(text: &str, detect_spacing: bool) -> String {
    let text = text
        .replace("\r\r\n", "\n")
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let mut lines = Vec::new();
    let mut gap = 0usize;
    for line in text.lines() {
        let line = line.trim_end_matches(|ch: char| {
            ch.is_whitespace() || matches!(ch, '\u{200b}' | '\u{feff}' | '\u{2060}')
        });
        if line.is_empty() {
            gap += 1;
            continue;
        }
        lines.push((gap, line));
        gap = 0;
    }
    let mut baseline = 0;
    let gaps = lines.len().saturating_sub(1);
    if detect_spacing && gaps >= 3 {
        let mut counts = std::collections::BTreeMap::new();
        for &(n, _) in lines.iter().skip(1) {
            *counts.entry(n).or_insert(0usize) += 1;
        }
        if let Some((&size, &count)) = counts.iter().max_by_key(|(_, n)| **n)
            && count * 3 >= gaps * 2
        {
            baseline = size;
        }
    }
    let mut result = String::new();
    for (index, &(gap, line)) in lines.iter().enumerate() {
        if index > 0 {
            result.push('\n');
            if gap > baseline {
                result.push('\n')
            }
        }
        result.push_str(line);
    }
    result
}

async fn body(client: &Client, link: &Url, id: &str, info: &mut Value) -> Result<String> {
    let meta = post(
        client,
        link,
        "mbox:readMessage",
        json!({"id":id,"markRead":false}),
    )
    .await?;
    let parts = &meta["var"];
    recipients(info, parts);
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
            .send(
                client
                    .get(url)
                    .header("referer", format!("{MAIL}/coremail/")),
            )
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
            clean_lines(&source, true)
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
pub async fn read(link: &Url, id: &str, unread: bool, client: Client) -> Result<Value> {
    let failure = || {
        Error::new(
            502,
            "CAMPUS_UNAVAILABLE",
            "暂时无法读取完整正文，请重试或进入邮箱查看。",
        )
    };
    let mut info = json!({});
    let text = tokio::time::timeout(Duration::from_secs(16), body(&client, link, id, &mut info))
        .await
        .map_err(|_| failure())?
        .map_err(|_| failure())?;
    info["text"] = Value::String(text);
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
    fn message_spacing_keeps_paragraphs_and_indentation() {
        assert_eq!(
            clean_lines("\r\n开头\r\n    缩进\r\n\r\n结尾\r\n \r\n", true),
            "开头\n    缩进\n\n结尾"
        );
        assert_eq!(clean_lines("甲\r\r\n乙\r\r\n丙", true), "甲\n乙\n丙");
        assert_eq!(
            clean_lines("一\n\n二\n \n三\n\u{200b}\n四\n\n\n新段\n\n", true),
            "一\n二\n三\n四\n\n新段"
        );
        assert_eq!(
            clean_lines(
                "通知\n\n\n\n\n会议\n\n\n\n\n地点\n\n\n\n\n日期\n\n\n\n\n",
                true
            ),
            "通知\n会议\n地点\n日期"
        );
        assert_eq!(
            clean_lines("a\nb\n\n\n\nc\nd\n\ne\n", true),
            "a\nb\n\nc\nd\n\ne"
        );
        assert_eq!(clean_lines("\n \u{feff}\n\u{200b}\n", true), "");
    }
    #[test]
    fn neighboring_blocks_do_not_add_two_breaks() {
        assert_eq!(
            plain_text("<div>甲</div>\n   <div><p>乙</p><p>丙</p></div><div>丁<br>戊</div>"),
            "甲\n乙\n丙\n丁\n戊"
        );
        assert_eq!(
            plain_text("<div>标题</div><div><br></div><div>正文</div>"),
            "标题\n\n正文"
        );
        assert_eq!(
            plain_text("<div>Hello \n  <b>world</b>!</div><pre>    one\n  two</pre>"),
            "Hello world!\n    one\n  two"
        );
        assert_eq!(plain_text("<p>甲</p><p>&nbsp;</p><p>乙</p>"), "甲\n\n乙");
    }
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
    #[tokio::test]
    async fn older_inbox_forwards_the_offset_and_preserves_unread_without_reading_bodies() {
        let router = Router::new().route(
            "/coremail/s/json",
            handle_post(|Json(v): Json<Value>| async move {
                assert_eq!(v["fid"], 1);
                assert_eq!(v["start"], 40);
                assert_eq!(v["limit"], PAGE_SIZE);
                assert_eq!(v["desc"], true);
                assert!(v.get("markRead").is_none());
                Json(json!({"code":"S_OK","total":41,"var":[{
                    "id":"old","receivedDate":"2026-01-23 01:02:03",
                    "from":"老师 <a@test.invalid>","subject":"Re: 课程报告","flags":{"read":false},
                    "header":{"Bcc":"private"},"sid":"private"
                }]}))
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = Url::parse(&format!(
            "http://{}/coremail/main.jsp?sid=fixture",
            listener.local_addr().unwrap()
        ))
        .unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let client = reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .into();
        let page = folder(&url, &client, false, 40).await.unwrap();
        server.abort();
        assert_eq!(page["total"], 41);
        assert_eq!(page["messages"][0]["pageStart"], 40);
        assert_eq!(page["messages"][0]["unread"], true);
        assert!(!page.to_string().contains("private"));
    }

    #[tokio::test]
    async fn sent_folder_only_returns_public_recipient_headers() {
        let router=Router::new().route("/coremail/s/json",handle_post(|Json(v):Json<Value>|async move{
            assert_eq!(v["fid"],3);
            assert_eq!(v["limit"],20);
            Json(json!({"code":"S_OK","total":1,"var":[{"id":"one","sentDate":"2026-12-01 12:05:10",
                "flags":{"read":false},"subject":"sent","to":"a@test.invalid",
                "cc":[{"email":"b@test.invalid"}],"header":{"Reply-To":"c@test.invalid","Bcc":"private"},
                "bcc":["private"],"sid":"private"}]}))
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = Url::parse(&format!(
            "http://{}/coremail/main.jsp?sid=test",
            listener.local_addr().unwrap()
        ))
        .unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let data = folder(
            &url,
            &reqwest::Client::builder()
                .no_proxy()
                .build()
                .unwrap()
                .into(),
            true,
            0,
        )
        .await
        .unwrap();
        server.abort();
        let msg = &data["messages"][0];
        assert_eq!(msg["to"], json!(["a@test.invalid"]));
        assert_eq!(msg["cc"], json!(["b@test.invalid"]));
        assert_eq!(msg["replyTo"], json!(["c@test.invalid"]));
        assert_eq!(msg["unread"], false);
        assert_eq!(msg["receivedAt"], "2026-12-01T12:05:10+08:00");
        assert!(!data.to_string().contains("private"));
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
        let result = read(&link, "demo", unread, reqwest::Client::new().into()).await;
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
