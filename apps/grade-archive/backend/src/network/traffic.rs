use crate::{App, Error, Result, Value, error::Input, json, platform};
use axum::{Json, extract::State};
use std::{
    collections::VecDeque,
    sync::atomic::Ordering,
    time::{Duration, Instant},
};

const KEY: &str = "network.trafficAlertMiB";
const MIB: u64 = 1024 * 1024;
#[derive(Default)]
pub(super) struct Monitor {
    threshold: u64,
    samples: VecDeque<(Instant, u64, u64)>,
    device: String,
    above: bool,
    last_alert: Option<(Instant, Value)>,
    unavailable: bool,
}
impl Monitor {
    pub(super) fn reset(&mut self, unavailable: bool) {
        self.samples.clear();
        self.unavailable = unavailable;
        self.above = false;
        self.last_alert = None;
    }
    fn volume(&self) -> Option<(u64, u64)> {
        let (start, rx0, tx0) = self.samples.front()?;
        let (end, rx1, tx1) = self.samples.back()?;
        Some((
            (rx1 - rx0).saturating_add(tx1 - tx0),
            end.duration_since(*start).as_secs(),
        ))
    }
    fn record(&mut self, now: Instant, device: String, rx: u64, tx: u64) {
        if self.device != device
            || self.samples.back().is_some_and(|(at, x, y)| {
                rx < *x || tx < *y || now.duration_since(*at).as_secs() > 25
            })
        {
            self.reset(false);
        }
        self.unavailable = false;
        self.device = device;
        self.samples.push_back((now, rx, tx));
        while self
            .samples
            .front()
            .is_some_and(|(at, _, _)| now.duration_since(*at) > Duration::from_secs(60))
        {
            self.samples.pop_front();
        }
        let Some((bytes, seconds)) = self.volume() else {
            return;
        };
        let limit = self.threshold * MIB;
        if self.threshold == 0 {
            return;
        }
        if bytes >= limit
            && !self.above
            && self
                .last_alert
                .as_ref()
                .is_none_or(|(at, _)| now.duration_since(*at).as_secs() >= 60)
        {
            self.last_alert = Some((
                now,
                json!({"at":crate::now(),"mib":bytes/MIB,"seconds":seconds}),
            ));
            self.above = true;
        } else if bytes < limit * 4 / 5 {
            self.above = false
        }
    }
    pub(super) fn view(&self) -> Value {
        let mut v = json!({"threshold":self.threshold,"unavailable":self.unavailable});
        if let Some((bytes, seconds)) = self.volume() {
            v["mib"] = json!((bytes as f64 / MIB as f64 * 10.).round() / 10.);
            v["seconds"] = json!(seconds);
        }
        if let Some((_, alert)) = &self.last_alert {
            v["alert"] = alert.clone()
        }
        v
    }
}

pub(super) fn restore(app: &App) {
    let value = app
        .db
        .setting(KEY, "0")
        .ok()
        .and_then(|s| s.parse::<u64>().ok())
        .filter(|n| *n <= 1_000_000)
        .unwrap_or_default();
    app.network.traffic.lock().threshold = value;
}
pub(super) async fn update(State(app): State<App>, Input(body): Input) -> Result<Json<Value>> {
    let threshold = body["threshold"]
        .as_u64()
        .filter(|n| *n <= 1_000_000)
        .filter(|_| body.as_object().is_some_and(|o| o.len() == 1))
        .ok_or_else(|| Error::invalid("请输入每分钟提醒阈值，单位 MiB"))?;
    let n = &app.network;
    {
        let mut guard = n.traffic.lock();
        app.db.set(KEY, &threshold.to_string())?;
        *guard = Monitor {
            threshold,
            ..Default::default()
        };
    }
    n.notify_state();
    n.traffic_change.notify_one();
    Ok(Json(n.snapshot()))
}
pub(super) async fn worker(app: App) {
    let n = &app.network;
    loop {
        let enabled = !n.sleeping() && n.traffic.lock().threshold > 0;
        if enabled {
            let snapshot = n.snapshot();
            let revision = n.revision.load(Ordering::Acquire);
            let env = snapshot["environment"].as_str().unwrap_or("");
            if snapshot["state"] == "online"
                && snapshot["verification"] == "portal"
                && matches!(env, "campus" | "dorm")
            {
                let Some(reading) = n.while_awake(platform::wifi::traffic()).await else {
                    continue;
                };
                let mut monitor = n.traffic.lock();
                if monitor.threshold > 0 && revision == n.revision.load(Ordering::Acquire) {
                    match reading {
                        Ok((id, rx, tx)) => monitor.record(
                            Instant::now(),
                            format!("{}-{env}-{id}", snapshot["ssid"]),
                            rx,
                            tx,
                        ),
                        Err(_) => monitor.reset(true),
                    }
                }
            } else {
                n.traffic.lock().reset(false)
            }
            let view = n.traffic.lock().view();
            n.tx.send_if_modified(|state| {
                if state["trafficMonitor"] == view {
                    return false;
                }
                state["trafficMonitor"] = view;
                true
            });
        }
        tokio::select! {
            _=app.shutdown.cancelled()=>break,
            _=n.traffic_change.notified()=>(),
            _=tokio::time::sleep(Duration::from_secs(9)),if enabled=>(),
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resets_gaps_and_interface_changes_and_avoids_repeated_alerts() {
        let mut m = Monitor {
            threshold: 100,
            ..Default::default()
        };
        let t = Instant::now();
        let stamp = |s| t + Duration::from_secs(s);
        m.record(t, "a".into(), 700 * MIB, 900 * MIB);
        assert!(m.last_alert.is_none());
        m.record(stamp(10), "a".into(), 790 * MIB, 920 * MIB);
        assert_eq!(m.view()["alert"]["mib"], 110);
        m.record(stamp(20), "a".into(), 950 * MIB, 930 * MIB);
        assert_eq!(m.view()["alert"]["mib"], 110);
        m.record(stamp(30), "a".into(), 10 * MIB, 9 * MIB);
        assert!(m.last_alert.is_none());
        m.record(stamp(40), "b".into(), 600 * MIB, 740 * MIB);
        assert_eq!(m.volume(), Some((0, 0)));
        m.record(stamp(120), "b".into(), 980 * MIB, 980 * MIB);
        assert!(m.last_alert.is_none());
        assert_eq!(m.volume(), Some((0, 0)));
    }
}
