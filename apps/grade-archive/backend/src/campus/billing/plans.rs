use super::{Client, SITE, authenticated, clean, request, reservation, unavailable};
use crate::{
    App, Error, Result, Value,
    error::Input,
    json,
    transport::{selector, text},
};
use axum::{Json, extract::State};
use serde::Deserialize;
use url::Url;

const PAGE: &str = "https://jfself.bjut.edu.cn/Self/service/package";
pub(super) async fn page(c: &Client) -> Result<String> {
    request(c, Url::parse(PAGE)?, None).await
}

struct Plans {
    choices: Vec<Value>,
    current: Option<Value>,
    book: Option<String>,
    cancel: Option<String>,
}
fn changed() -> Error {
    Error::conflict("套餐信息有变化，请刷新后重新选择")
}
fn uncertain() -> Error {
    Error::new(502, "PLAN_UNVERIFIED", "暂未确认办理结果，请先刷新下月套餐")
}
fn parse(raw: &str) -> Result<Plans> {
    let doc = authenticated(raw)?;
    let current = reservation(raw)?;
    let mut choices = Vec::new();
    for card in doc.select(&selector(
        "a.pick-card[data-package]:not(.disabled):not([disabled])",
    )) {
        let id = card
            .attr("data-package")
            .filter(|id| re!(r"^\d{1,12}$").is_match(id))
            .ok_or_else(unavailable)?;
        let label = |css: &str| {
            let v = clean(&text(
                card.select(&selector(css)).next().ok_or_else(unavailable)?,
            ));
            let value = v
                .split_once(['：', ':'])
                .map_or(v.as_str(), |(_, v)| v)
                .trim();
            if value.is_empty() {
                return Err(unavailable());
            }
            Ok(value.to_string())
        };
        let name = label(".pick-card-title")?;
        let desc = label(".pick-card-content")?;
        if choices
            .iter()
            .any(|v: &Value| v["id"] == id || v["name"] == name)
        {
            return Err(unavailable());
        }
        choices.push(json!({"id":id,"name":name,"description":desc}));
    }
    let book = re!(
        r#"(?s)\$\.post\(\s*["']doPackage["']\s*,\s*\{\s*csrftoken\s*:\s*['"]([\w-]{8,128})['"]"#
    )
    .captures(raw)
    .filter(|_| {
        doc.select(&selector("#submit:not([disabled])"))
            .next()
            .is_some()
    })
    .map(|c| c[1].to_owned());
    let cancel = re!(r#"\bAJAXCSRFTOKEN\s*=\s*['"]([\w-]{8,128})['"]"#)
        .captures(raw)
        .filter(|_| current.is_some() && raw.contains("undoPackage") && raw.contains("取消预约"))
        .map(|c| c[1].to_owned());
    Ok(Plans {
        choices,
        current,
        book,
        cancel,
    })
}
// The same menu can book a different month if the dialog was left open overnight.
fn billing_month() -> String {
    chrono::Utc::now()
        .with_timezone(&chrono::FixedOffset::east_opt(8 * 3600).unwrap())
        .format("%Y-%m")
        .to_string()
}

impl Plans {
    fn version(&self, binding: &str) -> String {
        crate::digest(
            json!([
                binding,
                billing_month(),
                self.current,
                self.choices,
                self.book.is_some(),
                self.cancel.is_some()
            ])
            .to_string(),
        )
    }
    fn display(&self, binding: &str) -> Value {
        json!({"choices":self.choices, "reserved":self.current,"revision":self.version(binding),
            "canBook":self.book.is_some() || self.cancel.is_some(), "canCancel":self.cancel.is_some()})
    }
    fn target(&self, cmd: &Change, binding: &str) -> Result<Option<Value>> {
        if cmd.revision != self.version(binding)
            || (self.current.is_some() && self.cancel.is_none())
        {
            return Err(changed());
        }
        if cmd.plan.is_empty() {
            return if self.current.is_some() {
                Ok(None)
            } else {
                Err(changed())
            };
        }
        let target = self
            .choices
            .iter()
            .find(|v| v["id"] == cmd.plan)
            .ok_or_else(changed)?;
        if self
            .current
            .as_ref()
            .is_some_and(|v| v["name"] == target["name"])
        {
            return Err(Error::invalid("下月已预约该套餐"));
        }
        if self.current.is_none() && self.book.is_none() {
            return Err(changed());
        }
        Ok(Some(target.clone()))
    }
}
async fn fresh(c: &Client) -> Result<Plans> {
    parse(&page(c).await?)
}

pub(in crate::campus) async fn view(State(s): State<App>, Input(v): Input) -> Result<Json<Value>> {
    if v != json!({}) {
        return Err(super::super::invalid());
    }
    let a = s.campus.account(&s, crate::accounts::Service::Network)?;
    let _guard = a.servicing.lock().await;
    let (c, _) = a
        .login_self_service(&s, false)
        .await
        .map_err(super::super::report)?;
    let plans = fresh(&c).await?;
    a.check(&s)?;
    Ok(Json(plans.display(&a.binding)))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    plan: String,
    revision: String,
    confirm: bool,
}

// The UI confirms the exact snapshot. Use new, page-specific tokens once only.
// A timeout after the POST is resolved solely by reading the reservation again.
async fn post_once(c: &Client, path: &str, fields: &[(&str, &str)]) -> Result<()> {
    let r = c
        .send(
            c.post(format!("{SITE}/Self/service/{path}"))
                .form(fields)
                .header("x-requested-with", "XMLHttpRequest")
                .header("origin", SITE)
                .header("referer", PAGE),
        )
        .await?;
    let data: Value = r.error_for_status()?.json().await?;
    if data["state"] != "success" {
        return Err(Error::conflict("自助服务未接受本次申请"));
    }
    Ok(())
}
pub(in crate::campus) async fn change(
    State(s): State<App>,
    Input(v): Input,
) -> Result<Json<Value>> {
    let cmd: Change = serde_json::from_value(v).map_err(|_| super::super::invalid())?;
    if !cmd.confirm {
        return Err(super::super::invalid());
    }
    let _network = s
        .network_login
        .try_lock()
        .map_err(|_| Error::conflict("校园网正在处理其他操作，请稍后重试"))?;
    let a = s.campus.account(&s, crate::accounts::Service::Network)?;
    let _guard = a
        .servicing
        .try_lock()
        .map_err(|_| Error::conflict("正在更新网费，请稍后再试"))?;
    let (c, _) = a
        .login_self_service(&s, true)
        .await
        .map_err(super::super::report)?;
    let mut plans = fresh(&c).await?;
    let month = billing_month();
    let target = plans.target(&cmd, &a.binding)?;
    a.check(&s)?;
    a.bill.lock().await.take();
    if let Some(token) = plans.cancel.as_deref() {
        let ack = post_once(&c, "undoPackage", &[("ajaxCsrfToken", token)]).await;
        plans = fresh(&c).await.map_err(|_| uncertain())?;
        if plans.current.is_some() {
            return Err(ack
                .err()
                .filter(|e| e.status == 409)
                .unwrap_or_else(uncertain));
        }
    }
    if let Some(target) = target {
        if month != billing_month() || !plans.choices.contains(&target) || plans.book.is_none() {
            return Err(Error::conflict("原预约已取消，新套餐暂不可办，请重新选择"));
        }
        a.check(&s)?;
        let ack = post_once(
            &c,
            "doPackage",
            &[
                ("csrftoken", plans.book.as_deref().unwrap()),
                ("serid", &cmd.plan),
                ("t", &rand::random::<f64>().to_string()),
            ],
        )
        .await;
        plans = fresh(&c).await.map_err(|_| uncertain())?;
        if !plans
            .current
            .as_ref()
            .is_some_and(|v| v["name"] == target["name"])
        {
            if plans.current.is_none() && ack.is_err() {
                return Err(Error::conflict("新套餐未预约成功，请核对下月套餐"));
            }
            return Err(uncertain());
        }
    }
    a.check(&s)?;
    Ok(Json(json!({"reserved":plans.current})))
}

#[cfg(test)]
mod tests {
    use super::*;
    const WEB: &str = r#"<h2>预约套餐</h2><a class="pick-card" data-package="8"><span class="pick-card-title">套餐： 学生套餐</span><span class="pick-card-content">描述： 每月20元</span></a><button id="submit"></button><script>$.post("doPackage", {csrftoken: 'new-secret',serid:id})</script>"#;
    #[test]
    fn choices_are_bound_to_account_price_and_current_booking() {
        let plans = parse(WEB).unwrap();
        let shown = plans.display("one");
        assert!(!shown.to_string().contains("secret"));
        let cmd = Change {
            revision: plans.version("one"),
            confirm: true,
            plan: "8".into(),
        };
        assert_eq!(
            plans.target(&cmd, "one").unwrap().unwrap()["name"],
            "学生套餐"
        );
        assert!(plans.target(&cmd, "other").is_err());
        assert!(
            parse(&WEB.replace("20元", "35元"))
                .unwrap()
                .target(&cmd, "one")
                .is_err()
        );
        let reserved=parse(&format!(r#"<div class="alert"><strong>当前已预约套餐：</strong><span>您已预约 2027-01-01 使用新套餐：普通 - 每月免费</span></div><button>取消预约</button><script>var AJAXCSRFTOKEN = "token-123"; $.post("undoPackage",{{}})</script>{WEB}"#)).unwrap();
        assert!(reserved.target(&cmd, "one").is_err());
        assert!(reserved.cancel.is_some());
        let mut change = Change {
            revision: reserved.version("one"),
            ..cmd
        };
        assert_eq!(
            reserved.target(&change, "one").unwrap().unwrap()["name"],
            "学生套餐"
        );
        change.plan.clear();
        assert!(reserved.target(&change, "one").unwrap().is_none());
        change.revision = plans.version("one");
        assert!(plans.target(&change, "one").is_err());
        let read_only = Plans {
            cancel: None,
            ..reserved
        };
        change.revision = read_only.version("one");
        assert!(read_only.target(&change, "one").is_err());
    }
}
