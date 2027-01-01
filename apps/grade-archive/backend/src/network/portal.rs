use super::wifi;
use crate::{App, Error, Result, Value, json, platform};
use bjut_sdk::{
    BjutClient, Config, Credentials,
    network::{Environment, Observation, PortalLogin},
    transport::Connectivity,
};

fn environment(env: &str) -> Environment {
    match env {
        "campus" => Environment::Campus,
        "dorm" => Environment::Dorm,
        _ => Environment::Unknown,
    }
}
pub(super) fn diagnostic(env: &str, e: &Error) -> Value {
    let error = bjut_sdk::Error::new(e.status.as_u16(), e.code, e.message.clone());
    json!(PortalLogin::diagnostic(environment(env), &error))
}
pub(super) async fn detect(
    app: &App,
    configured: bool,
    partial: impl FnOnce(Value),
) -> Result<(Value, Observation)> {
    let sdk = BjutClient::new(Config::default())?.with_routes(
        app.campus_routes.clone(),
        Connectivity::new(app.network.revision.clone(), Default::default()),
    );
    let wifi = wifi::current().await?;
    let hint = Environment::from_ssid(wifi.ssid.as_deref());
    let mut data = serde_json::to_value(&wifi)?;
    data["configured"] = configured.into();
    data["environment"] = json!(hint);
    data["state"] = "unknown".into();
    data["verification"] = "unknown".into();
    partial(data.clone());
    let observation = sdk.network().probe(hint).await?;
    let fields = json!(observation.status());
    data.as_object_mut()
        .ok_or_else(Error::internal)?
        .extend(fields.as_object().ok_or_else(Error::internal)?.clone());
    Ok((data, observation))
}
pub(super) async fn authenticate(observation: Observation, name: &str, pw: &str) -> Result<Value> {
    let login = observation.authenticate(Credentials::new(name, pw)).await?;
    if let Some(saved) = login.connection_state() {
        platform::atomic_write(
            &platform::data_dir("BJUT Network").join("state.json"),
            &serde_json::to_vec(saved)?,
        )?;
    }
    Ok(json!(login))
}
pub fn result(env: &str, state: &str, ok: bool, message: &str, code: &str) -> Value {
    let mut v = json!({"environment":env,"state":state,"success":ok,"message":message});
    if !code.is_empty() {
        v["code"] = code.into()
    }
    v
}
pub fn failure(env: &str, code: &str) -> Value {
    let msg = match code {
        "auto_paused" => "自动联网已暂停。",
        "setup_required" => "请在设置中保存校园网账号和密码。",
        "portal_not_found" => "未发现可识别的北工大认证门户。",
        _ => "认证请求失败，请稍后重试。",
    };
    result(
        env,
        if env == "unknown" {
            "unknown"
        } else {
            "captive"
        },
        false,
        msg,
        code,
    )
}
