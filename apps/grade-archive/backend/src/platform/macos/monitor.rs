use crate::{App, Error, Result, Value, platform};
use std::{
    path::PathBuf,
    process::Stdio,
    sync::atomic::Ordering,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    time::sleep,
};
async fn watch_once(app: &App) -> Result<()> {
    let path = std::env::var_os("BJUT_NETWORK_WATCH_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|| platform::data_dir("BJUT Network").join("network-watch"));
    let mut child = platform::command(path.to_str().ok_or_else(Error::internal)?)
        .env(
            "BJUT_NETWORK_SLEEPING",
            if app.network.sleeping() { "1" } else { "0" },
        )
        .stdout(Stdio::piped())
        .spawn()?;
    let mut lines = BufReader::new(child.stdout.take().ok_or_else(Error::internal)?).lines();
    loop {
        let line = tokio::select! {
            _ = app.shutdown.cancelled() => {
                let _ = child.kill().await;
                return Ok(());
            }
            next = lines.next_line() => next?,
        };
        let Some(line) = line else {
            let _ = child.wait().await;
            return Err(Error::internal());
        };
        if line.len() > 65536 {
            return Err(Error::internal());
        }
        let Ok(event) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        handle_event(app, &event);
    }
}
fn handle_event(app: &App, event: &Value) {
    let n = &app.network;
    match event["event"].as_str() {
        Some("sleep") => n.set_sleeping(true),
        Some("wake") => n.set_sleeping(false),
        Some("network-change") => n.change(),
        Some("ready") if n.monitor_error.swap(false, Ordering::AcqRel) => {
            n.notify_state();
            n.change();
        }
        _ => {}
    }
}

pub async fn watch(app: App) {
    let mut wait = 3;
    while !app.shutdown.is_cancelled() {
        let start = Instant::now();
        if watch_once(&app).await.is_ok() {
            break;
        }
        app.network.monitor_error.store(true, Ordering::Release);
        app.network.notify_state();
        if start.elapsed().as_secs() > 60 {
            wait = 3
        }
        tokio::select! {_=app.shutdown.cancelled()=>break,_=sleep(Duration::from_secs(wait))=>()}
        wait = (wait * 2).min(60);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn background_events_cannot_resume_a_sleeping_monitor() {
        let (_dir, app) = crate::tests::fixture();
        let send = |event: &str| handle_event(&app, &crate::json!({"event":event}));
        send("sleep");
        app.network.monitor_error.store(true, Ordering::Release);
        for event in ["sleep", "network-change", "ready", "network-change"] {
            send(event);
            assert!(app.network.sleeping());
        }
        send("wake");
        assert!(!app.network.sleeping());
        send("wake");
        assert!(!app.network.sleeping());
    }
}
