use super::user;
use crate::{App, Result, Value, json};
use axum::{
    extract::State,
    http::header,
    response::{
        IntoResponse, Sse,
        sse::{Event, KeepAlive},
    },
};
use futures_util::StreamExt;
use std::{convert::Infallible, sync::Arc, time::Duration};
use tokio::sync::watch;
use tokio_stream::wrappers::WatchStream;

// Only the current snapshot is needed. A reconnect starts at the latest
// state, and slow browsers never make a query wait.
struct Snapshot {
    owner: String,
    value: Value,
}

pub(super) struct Progress(watch::Sender<Option<Arc<Snapshot>>>);
impl Default for Progress {
    fn default() -> Self {
        Self(watch::channel(None).0)
    }
}
impl Progress {
    pub fn clear(&self) {
        self.0.send_replace(None);
    }

    pub fn loading(&self, owner: &str) -> Option<Value> {
        self.0
            .borrow()
            .as_ref()
            .filter(|v| v.owner == owner && v.value["kind"] == "loading")
            .map(|v| v.value.clone())
    }
}

// The enrollment access lock serializes school requests. This guard lives
// inside the lock, so every early return clears its own snapshot.
pub(super) struct Activity<'a> {
    stream: &'a Progress,
    owner: &'a str,
}
impl<'a> Activity<'a> {
    pub fn new(app: &'a App, owner: &'a str) -> Self {
        Self {
            stream: &app.academics.enrollment.progress,
            owner,
        }
    }
    fn publish(&self, value: Value) {
        self.stream.0.send_replace(Some(Arc::new(Snapshot {
            owner: self.owner.into(),
            value,
        })));
    }
    pub fn loading(&self, message: &str, completed: usize, total: usize) {
        self.publish(
            json!({"kind":"loading","message":message,"completed":completed,"total":total}),
        );
    }
}
impl Drop for Activity<'_> {
    fn drop(&mut self) {
        self.stream.clear();
    }
}

pub(super) async fn events(State(app): State<App>) -> Result<impl IntoResponse> {
    let owner = user(&app)?;
    let updates = app.academics.enrollment.progress.0.subscribe();
    let stream = WatchStream::new(updates)
        .map(move |snapshot| {
            let data = match snapshot.as_deref() {
                Some(s) if s.owner == owner => s.value.to_string(),
                _ => r#"{"kind":"idle"}"#.to_string(),
            };
            Ok::<_, Infallible>(Event::default().data(data))
        })
        .take_until(app.shutdown.clone().cancelled_owned());
    Ok((
        [
            (header::CACHE_CONTROL, "no-store, no-transform"),
            (header::HeaderName::from_static("x-accel-buffering"), "no"),
        ],
        Sse::new(stream).keep_alive(
            KeepAlive::new()
                .interval(Duration::from_secs(15))
                .text("keepalive"),
        ),
    ))
}
