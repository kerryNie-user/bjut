// A Coremail compose session belongs to one freshly verified MY binding.
// No network fallback, redirect or resend after the delivery step.
mod draft;
mod receipt;
#[cfg(test)]
mod tests;

use super::report;
use crate::{App, Error, Result, Value, accounts::Service, digest, error::Input, json};
use axum::{Json, extract::State};
pub(super) use bjut_sdk::my::mail::valid_address;
use bjut_sdk::my::mail::{Draft as Mail, PreparedMail};
use draft::Draft;
use receipt::{Receipt, uncertain};

async fn deliver(app: &App, receipt: &Receipt, submission: PreparedMail) -> Result<Option<String>> {
    if !receipt.reserve(app)? {
        return if receipt.sent(app)? {
            Ok(None)
        } else {
            Err(uncertain())
        };
    }
    match submission.send().await {
        Ok(mid) => {
            // A local disk error cannot turn a remote acknowledgement into a retry.
            let _ = receipt.finish(app, "sent");
            Ok(mid)
        }
        Err(e) if e.code == "MAIL_REJECTED" => {
            receipt.finish(app, "rejected").map_err(|_| uncertain())?;
            Err(e.into())
        }
        Err(e) => Err(e.into()),
    }
}

fn original_present(overview: &Value, d: &Mail, mid: &str) -> bool {
    overview["mailboxes"]
        .as_array()
        .and_then(|boxes| {
            boxes
                .iter()
                .find(|b| b["id"] == d.mailbox_id && b["address"] == d.sender)
        })
        .and_then(|b| b["inbox"]["messages"].as_array())
        .is_some_and(|items| items.iter().any(|m| m["id"] == mid))
}

pub(super) async fn send(State(app): State<App>, Input(data): Input) -> Result<Json<Value>> {
    let fp = digest(serde_json::to_vec(&data)?);
    let d: Draft = serde_json::from_value(data).map_err(|_| Error::invalid("请检查邮件内容"))?;
    let request_id = d.request_id.clone();
    let (d, history) = d.into_mail()?;
    let account = app.campus.account(&app, Service::My)?;
    let receipt = Receipt::new(&account.name, &request_id, fp);
    let ok = || Json(json!({"sent":true}));
    if receipt.sent(&app)? {
        return Ok(ok());
    }
    if let Some(mid) = &d.reply_to_id
        && d.reply_start.is_none()
        && !original_present(&account.overview(&app, false).await?, &d, mid)
    {
        return Err(Error::invalid("找不到原邮件，请刷新邮箱后重新打开"));
    }
    let portal = account.portal(&app).await.map_err(report)?;
    let mailbox = portal
        .mail(&d.mailbox_id)
        .await
        .map_err(|e| report(e.into()))?;
    account.check(&app)?;
    let prepared = mailbox.prepare_with_history(d, &history).await?;
    account.check(&app)?;
    match deliver(&app, &receipt, prepared).await? {
        Some(mid) => Ok(Json(json!({"sent":true,"sentId":mid}))),
        None => Ok(ok()),
    }
}
