use crate::{Error, Result};
use std::{
    future::Future,
    sync::atomic::{AtomicUsize, Ordering},
};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

pub struct Control {
    paused: watch::Sender<bool>,
    active: AtomicUsize,
    pub stop: CancellationToken,
}
impl Default for Control {
    fn default() -> Self {
        Self {
            paused: watch::channel(false).0,
            active: AtomicUsize::new(0),
            stop: CancellationToken::new(),
        }
    }
}
fn cancelled() -> Error {
    Error::conflict("任务已取消")
}

impl Control {
    pub fn state(&self) -> &'static str {
        if self.stop.is_cancelled() {
            "cancelling"
        } else if !*self.paused.borrow() {
            "running"
        } else if self.active.load(Ordering::Acquire) > 0 {
            "pausing"
        } else {
            "paused"
        }
    }
    pub fn pause(&self, value: bool) {
        self.paused.send_replace(value);
    }
    pub async fn checkpoint(&self) -> Result<()> {
        let mut receiver = self.paused.subscribe();
        tokio::select! {
            biased;
            _=self.stop.cancelled()=>Err(cancelled()),
            v=receiver.wait_for(|p|!p)=>v.map(|_|()).map_err(|_|cancelled())
        }
    }
    // A pause lets ongoing transfers finish. Cancellation drops the future,
    // including its response stream and any unpublished temporary file.
    pub async fn run<T>(&self, work: impl Future<Output = Result<T>>) -> Result<T> {
        struct InFlight<'a>(&'a AtomicUsize);
        impl Drop for InFlight<'_> {
            fn drop(&mut self) {
                self.0.fetch_sub(1, Ordering::AcqRel);
            }
        }
        loop {
            self.checkpoint().await?;
            let paused = self.paused.borrow();
            if !*paused {
                self.active.fetch_add(1, Ordering::AcqRel);
                break;
            }
        }
        let _guard = InFlight(&self.active);
        tokio::select! {biased;_=self.stop.cancelled()=>Err(cancelled()),result=work=>result}
    }
}

// The SDK does not own the task, pause switch or retry queue.
impl chaoxing_sdk::RequestPolicy for Control {
    fn run<'a>(&'a self, request: chaoxing_sdk::PageFuture<'a>) -> chaoxing_sdk::PageFuture<'a> {
        Box::pin(async move {
            self.run(async { Ok(request.await) })
                .await
                .map_err(|_| chaoxing_sdk::Error::cancelled())?
        })
    }
}
