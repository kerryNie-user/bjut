pub use crate::platform::wifi::{authorize, connect_preferred, current};
use serde::Serialize;
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Wifi {
    pub ssid: Option<String>,
    pub(crate) ssid_status: &'static str,
    pub wifi_connected: Option<bool>,
}
pub fn environment(ssid: Option<&str>) -> &'static str {
    let s = ssid.unwrap_or_default().trim().to_ascii_lowercase();
    if s == "bjut_wifi" {
        "campus"
    } else if s.starts_with("bjut-sushe-") {
        "dorm"
    } else {
        "unknown"
    }
}
pub(crate) fn info(name: &str, active: Option<bool>) -> Wifi {
    let name = name.trim();
    let status = if active == Some(false) {
        "disconnected"
    } else if name.eq_ignore_ascii_case("<redacted>") {
        "restricted"
    } else if name.is_empty() {
        "unavailable"
    } else {
        "available"
    };
    let ssid = (status == "available").then(|| name.to_owned());
    Wifi {
        wifi_connected: if ssid.is_some() { Some(true) } else { active },
        ssid,
        ssid_status: status,
    }
}
