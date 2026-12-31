//! Discover and probe campus routes without HTTP credentials, proxy changes,
//! or global DNS overrides. A service can have multiple inseparable origins.
use super::{Interface, Route};
use crate::{Error, Result, platform};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::{
    sync::{Mutex, OnceCell},
    time::timeout,
};
use url::Url;

pub const SCHOOL: &str = "https://jwglxt.bjut.edu.cn";
pub const BILLING: &str = "https://jfself.bjut.edu.cn";
pub const MY: &str = "https://my.bjut.edu.cn";
pub const CAS: &str = "https://cas.bjut.edu.cn";
pub const MAIL: &str = "https://mail.bjut.edu.cn";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Service {
    School,
    Billing,
    My,
    Mail,
}
impl Service {
    pub const ALL: [Self; 4] = [Self::School, Self::Billing, Self::My, Self::Mail];
    pub fn origins(self) -> &'static [&'static str] {
        match self {
            Self::School => &[SCHOOL],
            Self::Billing => &[BILLING],
            Self::My => &[MY, CAS],
            Self::Mail => &[MAIL],
        }
    }
}
pub type Revision = (u64, u64);
struct Snapshot<T> {
    revision: Revision,
    result: Arc<OnceCell<(Instant, T)>>,
}
type Slot<T> = Mutex<Option<Snapshot<T>>>;
#[derive(Default)]
pub struct Routes {
    adapters: Slot<Vec<Interface>>,
    paths: [Slot<Option<Route>>; Service::ALL.len()],
}

async fn cached<T: Clone>(
    slot: &Slot<T>,
    rev: Revision,
    ttl: Duration,
    build: impl Future<Output = T>,
) -> T {
    // Only share work on the same connection. A slow request on a network
    // we have just left must not delay probing a newly attached adapter.
    let result = {
        let mut slot = slot.lock().await;
        if slot.as_ref().is_none_or(|entry| {
            entry.revision != rev
                || entry
                    .result
                    .get()
                    .is_some_and(|(at, _)| at.elapsed() >= ttl)
        }) {
            *slot = Some(Snapshot {
                revision: rev,
                result: Arc::default(),
            });
        }
        slot.as_ref().unwrap().result.clone()
    };
    result
        .get_or_init(|| async {
            let value = build.await;
            (Instant::now(), value)
        })
        .await
        .1
        .clone()
}

impl Routes {
    pub async fn direct(&self, service: Service, rev: Revision) -> Option<Route> {
        // Coalesce concurrent checks per destination. The independent slots do
        // not serialize MY, grade queries and billing behind one slow server.
        cached(
            &self.paths[service as usize],
            rev,
            Duration::from_secs(15),
            async {
                let urls = service
                    .origins()
                    .iter()
                    .map(|site| Url::parse(site))
                    .collect::<std::result::Result<Vec<_>, _>>()
                    .ok()?;
                self.probe(&urls, rev).await
            },
        )
        .await
    }

    pub async fn custom(&self, base: &Url, rev: Revision) -> Result<Route> {
        self.probe(std::slice::from_ref(base), rev)
            .await
            .ok_or_else(Error::remote)
    }

    async fn probe(&self, urls: &[Url], rev: Revision) -> Option<Route> {
        let adapters = cached(&self.adapters, rev, Duration::from_secs(5), async {
            timeout(Duration::from_secs(5), platform::interfaces(false))
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or_default()
        })
        .await;
        let attempts = adapters.into_iter().map(|adapter| async move {
            let route = Route::resolve(adapter, urls).await?;
            route.reachable().await?;
            Ok::<_, Error>(route)
        });
        // Try the preferred physical route first. A stale Ethernet link
        // must not cause an unnecessary VPN switch if Wi-Fi still works.
        use futures_util::{StreamExt, stream};
        let mut candidates = stream::iter(attempts).buffer_unordered(2);
        timeout(Duration::from_secs(5), async {
            while let Some(result) = candidates.next().await {
                if let Ok(route) = result {
                    return Some(route);
                }
            }
            None
        })
        .await
        .unwrap_or_default()
    }
}

pub fn changed() -> Error {
    Error::new(409, "NETWORK_CHANGED", "网络连接已变化，请重试")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn concurrent_checks_share_work_until_network_or_login_changes() {
        let slot = Slot::default();
        let read = |rev, val| {
            cached(&slot, rev, Duration::from_secs(5), async move {
                tokio::task::yield_now().await;
                val
            })
        };
        let (a, b) = tokio::join!(read((1, 0), 1), read((1, 0), 2));
        assert_eq!(a, b);
        assert_eq!(read((1, 1), 3).await, 3);
        assert_eq!(read((2, 1), 4).await, 4);
    }
    #[tokio::test]
    async fn a_new_network_does_not_queue_behind_a_stalled_probe() {
        let slot = Slot::default();
        let ttl = Duration::from_secs(5);
        let stalled = cached(&slot, (1, 0), ttl, std::future::pending::<u32>());
        tokio::pin!(stalled);
        assert!(futures_util::poll!(&mut stalled).is_pending());
        assert_eq!(
            timeout(
                Duration::from_millis(400),
                cached(&slot, (2, 0), ttl, async { 5 })
            )
            .await
            .unwrap(),
            5
        );
    }
}
