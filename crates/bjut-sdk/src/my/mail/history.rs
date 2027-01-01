//! Quoted replies only accept text. No markup, style or URL from the source
//! email can become part of the HTML template.
use super::Draft;
use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use std::fmt::Write;

/// One prior message, newest first. Both fields are plain text.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ReplyQuote {
    pub attribution: String,
    pub text: String,
}

const COLORS: [&str; 5] = ["#5046cf", "#007e96", "#16803c", "#9144ac", "#a44e12"];
pub(super) const MAX_BYTES: usize = 512 * 1024;

impl Draft {
    /// Validate a reply without starting a mailbox session or uploading files.
    pub fn validate_with_history(&self, history: &[ReplyQuote]) -> Result<()> {
        self.validate()?;
        if history.is_empty() {
            return Ok(());
        }
        if self.reply_to_id.is_none() || history.len() > 32 {
            return Err(Error::invalid("请检查原邮件和历史引用层数"));
        }
        let mut remaining = MAX_BYTES - self.text.len();
        for quote in history {
            if quote.attribution.trim().is_empty()
                || quote.attribution.len() > 2048
                || quote.attribution.chars().any(char::is_control)
                || quote.text.contains('\0')
            {
                return Err(Error::invalid("历史引用含有无效内容"));
            }
            remaining = remaining
                .checked_sub(quote.attribution.len() + quote.text.len())
                .ok_or_else(too_long)?;
        }
        Ok(())
    }
}

fn too_long() -> Error {
    Error::invalid("正文和历史引用过长，请缩短正文或取消随信发送历史")
}

fn text(out: &mut String, value: &str) {
    let mut chars = value.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            '\r' => {
                chars.next_if_eq(&'\n');
                out.push_str("<br>");
            }
            '\n' => out.push_str("<br>"),
            _ => out.push(ch),
        }
    }
}

// Keep styles inline for clients that discard stylesheets. Limit indentation
// on deep threads while retaining a separate semantic quote for each message.
pub(super) fn render(body: &str, history: &[ReplyQuote]) -> Result<String> {
    let mut html = String::from(
        r#"<div style="font-size:15px;line-height:1.6;overflow-wrap:anywhere;word-break:break-word"><div dir="auto" style="white-space:pre-wrap">"#,
    );
    text(&mut html, body);
    html.push_str("</div>");
    for (i, quote) in history.iter().enumerate() {
        let color = COLORS[i % COLORS.len()];
        let indent = if i < 6 { 12 } else { 2 };
        let line = if i < 6 { 3 } else { 1 };
        write!(html, r#"<blockquote type="cite" style="margin:16px 0 0;padding:0 0 0 {indent}px;border-left:{line}px solid {color};color:{color}"><div dir="auto" style="margin-bottom:8px;font-weight:500">"#).unwrap();
        text(&mut html, &quote.attribution);
        html.push_str(r#"</div><div dir="auto" style="white-space:pre-wrap">"#);
        text(&mut html, &quote.text);
        html.push_str("</div>");
    }
    for _ in history {
        html.push_str("</blockquote>");
    }
    html.push_str("</div>");
    if html.len() > MAX_BYTES {
        return Err(too_long());
    }
    Ok(html)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::my::mail::message::plain_text;

    fn draft() -> Draft {
        Draft {
            mailbox_id: "box".into(),
            sender: "sender@example.invalid".into(),
            to: vec!["recipient@example.invalid".into()],
            text: "收到，谢谢！".into(),
            reply_to_id: Some("original".into()),
            ..Draft::default()
        }
    }

    #[test]
    fn layered_reply_round_trip_preserves_text_without_active_markup() {
        let history = [
            ReplyQuote {
                attribution: "2026年12月3日 09:21，老师 <t@example.invalid> 写道：".into(),
                text: "A & B < C\n  第二行".into(),
            },
            ReplyQuote {
                attribution: "2026年12月3日 08:00，学生 写道：".into(),
                text: "<script>alert(1)</script>\n<img src=\"https://example.invalid\">".into(),
            },
        ];
        let html = render("谢谢 😄\r\n</div><b>测试</b>", &history).unwrap();
        assert_eq!(html.matches("<blockquote ").count(), 2);
        assert!(html.ends_with("</blockquote></blockquote></div>"));
        assert!(!html.contains("<script"));
        assert!(!html.contains("<img"));
        assert!(!html.contains("<b>"));
        let back = plain_text(&html);
        assert!(back.starts_with("谢谢 😄\n</div><b>测试</b>\n"));
        for quote in history {
            assert!(back.contains(&quote.attribution));
            assert!(back.contains(&quote.text));
        }
    }

    #[test]
    fn history_cannot_replace_a_reply_or_exceed_the_limits() {
        let mut draft = draft();
        let mut history = vec![ReplyQuote {
            attribution: "老师 写道：".into(),
            text: "原文".into(),
        }];
        draft.validate_with_history(&history).unwrap();
        draft.text.clear();
        assert!(draft.validate_with_history(&history).is_err());
        draft.text = "回复".into();
        draft.reply_to_id = None;
        assert!(draft.validate_with_history(&history).is_err());
        draft.reply_to_id = Some("mid".into());
        history[0].text = "a".repeat(MAX_BYTES);
        assert!(draft.validate_with_history(&history).is_err());
        history[0].text = "&".repeat(MAX_BYTES / 4);
        assert!(render(&draft.text, &history).is_err());
        history[0].attribution.push('\n');
        assert!(draft.validate_with_history(&history).is_err());
    }
}
