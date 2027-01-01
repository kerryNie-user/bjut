use crate::{App, Error, Result, Value, error::Input, json};
use axum::{Json, extract::State};
use bjut_sdk::network::PlanChange;
pub(super) async fn view(State(s): State<App>, Input(v): Input) -> Result<Json<Value>> {
    if v != json!({}) {
        return Err(super::invalid());
    }
    let a = s.campus.account(&s, crate::accounts::Service::Network)?;
    let _guard = a.servicing.lock().await;
    let c = a
        .login_self_service(&s, false)
        .await
        .map_err(super::report)?;
    let plans = c.plans().await?;
    a.check(&s)?;
    Ok(Json(json!(plans)))
}
pub(super) async fn change(State(s): State<App>, Input(v): Input) -> Result<Json<Value>> {
    let cmd: PlanChange = serde_json::from_value(v).map_err(|_| super::invalid())?;
    if !cmd.confirm {
        return Err(super::invalid());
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
    let c = a
        .login_self_service(&s, true)
        .await
        .map_err(super::report)?;
    a.check(&s)?;
    a.bill.lock().await.take();
    let updated = c.change_plan(cmd).await?;
    a.check(&s)?;
    Ok(Json(json!({"reserved":updated})))
}
