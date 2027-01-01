//! Discover and probe campus routes without HTTP credentials, proxy changes,
//! or global DNS overrides. A service can have multiple inseparable origins.
use super::{Interface, Route};
use crate::{Error, Result};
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
    provider: Option<Arc<dyn InterfaceProvider>>,
    adapters: Slot<Vec<Interface>>,
    paths: [Slot<Option<Route>>; Service::ALL.len()],
}

async fn cached<T: Clone, F: Future<Output = T>>(
    slot: &Slot<T>,
    rev: Revision,
    ttl: Duration,
    build: impl FnOnce() -> F,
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
            // Only a cache miss constructs the probe. Never store nested probe
            // futures in every caller (including tasks waiting on the same slot).
            let value = Box::pin(build()).await;
            (Instant::now(), value)
        })
        .await
        .1
        .clone()
}

/// A platform integration can supply its own already filtered adapter list.
/// An empty list means no trusted direct route, never system DNS fallback.
pub trait InterfaceProvider: Send + Sync {
    fn interfaces(
        &self,
        wifi_only: bool,
    ) -> futures_util::future::BoxFuture<'_, Result<Vec<Interface>>>;
}

impl Routes {
    pub(crate) async fn select<E: From<Error>>(
        &self,
        service: Service,
        rev: Revision,
        seconds: u64,
        policy: crate::AccessPolicy,
        gateway: impl Future<Output = std::result::Result<super::Channel, E>>,
    ) -> std::result::Result<super::Channel, E> {
        select_path(self.direct(service, rev).await, seconds, policy, gateway).await
    }

    pub fn with_provider(provider: Arc<dyn InterfaceProvider>) -> Self {
        Self {
            provider: Some(provider),
            ..Self::default()
        }
    }

    pub(super) async fn interfaces(&self, wifi_only: bool) -> Result<Vec<Interface>> {
        match &self.provider {
            Some(provider) => provider.interfaces(wifi_only).await,
            None => super::system::interfaces(wifi_only).await,
        }
    }

    pub async fn direct(&self, service: Service, rev: Revision) -> Option<Route> {
        // Coalesce concurrent checks per destination. The independent slots do
        // not serialize MY, grade queries and billing behind one slow server.
        cached(
            &self.paths[service as usize],
            rev,
            Duration::from_secs(15),
            || async {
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
        let adapters = cached(&self.adapters, rev, Duration::from_secs(5), || async {
            timeout(Duration::from_secs(5), self.interfaces(false))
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

async fn select_path<E: From<Error>>(
    direct: Option<Route>,
    seconds: u64,
    policy: crate::AccessPolicy,
    gateway: impl Future<Output = std::result::Result<super::Channel, E>>,
) -> std::result::Result<super::Channel, E> {
    if let Some(route) = direct {
        return Ok(super::Channel::physical(route, seconds)?);
    }
    match policy {
        crate::AccessPolicy::DirectOnly => Err(Error::remote().into()),
        crate::AccessPolicy::Auto => gateway.await,
    }
}
pub fn requires_gateway() -> Error {
    Error::new(401, "WEBVPN_REQUIRED", "校内服务无法直连，需要登录 WebVPN")
}

pub fn changed() -> Error {
    Error::new(409, "NETWORK_CHANGED", "网络连接已变化，请重试")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn a_reachable_school_site_never_opens_the_vpn_vault() {
        use crate::AccessPolicy::*;
        let route = Route::resolve(
            Interface::loopback(),
            &[Url::parse("http://192.0.2.1/").unwrap()],
        )
        .await
        .unwrap();
        let never = || async { panic!("unexpected login") };
        assert!(
            select_path::<Error>(Some(route), 5, Auto, never())
                .await
                .is_ok()
        );
        assert!(
            select_path::<Error>(None, 5, DirectOnly, never())
                .await
                .is_err()
        );
        for failure in [requires_gateway(), changed()] {
            let code = failure.code;
            assert_eq!(
                select_path(None, 5, Auto, async { Err(failure) })
                    .await
                    .err()
                    .unwrap()
                    .code,
                code
            );
        }
        assert!(
            select_path::<Error>(None, 5, Auto, async { Ok(reqwest::Client::new().into()) })
                .await
                .is_ok()
        );
    }
    #[tokio::test]
    async fn concurrent_checks_share_work_until_network_or_login_changes() {
        let slot = Slot::default();
        let read = |rev, val| {
            cached(&slot, rev, Duration::from_secs(5), move || async move {
                tokio::task::yield_now().await;
                val
            })
        };
        let (a, b) = tokio::join!(read((1, 0), 1), read((1, 0), 2));
        assert_eq!(a, b);
        assert_eq!(
            cached(
                &slot,
                (1, 0),
                Duration::from_secs(5),
                || -> std::future::Ready<i32> { panic!("a cache hit must not create a probe") }
            )
            .await,
            a
        );
        assert_eq!(read((1, 1), 3).await, 3);
        assert_eq!(read((2, 1), 4).await, 4);
    }
    #[tokio::test]
    async fn a_new_network_does_not_queue_behind_a_stalled_probe() {
        let slot = Slot::default();
        let ttl = Duration::from_secs(5);
        let stalled = cached(&slot, (1, 0), ttl, std::future::pending::<u32>);
        tokio::pin!(stalled);
        assert!(futures_util::poll!(&mut stalled).is_pending());
        assert_eq!(
            timeout(
                Duration::from_millis(400),
                cached(&slot, (2, 0), ttl, || async { 5 })
            )
            .await
            .unwrap(),
            5
        );
    }
}

#[tokio::test]
#[ignore = "requires campus network, no credentials"]
async fn physical_public_services() {
    use crate::transport::{Channel, Route};
    use url::Url;
    let routes = Routes::default();
    let mut unavailable = Vec::new();
    for service in Service::ALL {
        let route = routes.direct(service, (0, 0)).await;
        eprintln!("{service:?} DNS + TLS: {}", route.is_some());
        let Some(route) = route else {
            unavailable.push(service);
            let urls = service
                .origins()
                .iter()
                .map(|s| Url::parse(s).unwrap())
                .collect::<Vec<_>>();
            let adapters = crate::transport::system::interfaces(false).await.unwrap();
            for (index, iface) in adapters.into_iter().enumerate() {
                eprintln!("Interface {index}, resolvers {}", iface.servers.len());
                match Route::resolve(iface, &urls).await {
                    Err(e) => eprintln!("{service:?} DNS failed: {}", e.code),
                    Ok(route) => eprintln!(
                        "{service:?} DNS ok, TLS: {}",
                        route.reachable().await.is_ok()
                    ),
                }
            }
            continue;
        };
        if service == Service::School {
            let url = Url::parse("https://jwglxt.bjut.edu.cn/xtgl/login_slogin.html").unwrap();
            let http = Channel::physical(route, 10).unwrap();
            let response = http.send(http.get(url.clone())).await.unwrap();
            assert_eq!(response.url(), &url);
            assert!(response.status().is_success(), "HTTP {}", response.status());
            assert!(response.text().await.unwrap().contains("yhm"));
        }
    }
    let url = Url::parse(crate::network::CAMPUS).unwrap();
    let portal = crate::transport::portal(
        &routes,
        &super::Connectivity::default().snapshot(),
        url,
        None,
    )
    .await
    .is_ok_and(|r| !r.status().is_server_error());
    eprintln!("Campus login page: {portal}");
    assert!(
        unavailable.is_empty() && portal,
        "unavailable: {unavailable:?}, portal: {portal}"
    );
}
