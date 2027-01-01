//! Client construction is local and side-effect free. Requests and authentication
//! happen only on explicit service calls.
#[cfg(feature = "webvpn")]
use crate::webvpn;
use crate::{
    Config, Error, Result,
    transport::{
        self, Channel, Connectivity,
        campus::{self, Routes, Service},
    },
};
use std::sync::Arc;

#[cfg(feature = "webvpn")]
type GatewayProvider =
    dyn Fn() -> futures_util::future::BoxFuture<'static, Result<webvpn::Session>> + Send + Sync;

/// Borrow credentials for one login. They are never written to disk or logged.
#[derive(Clone, Copy)]
pub struct Credentials<'a> {
    pub username: &'a str,
    pub password: &'a str,
}

impl<'a> Credentials<'a> {
    pub fn new(username: &'a str, password: &'a str) -> Self {
        Self { username, password }
    }
    pub(crate) fn validate(self) -> Result<Self> {
        if self.username.trim().is_empty()
            || self.username.chars().any(char::is_control)
            || self.password.is_empty()
            || self.password.contains('\0')
        {
            return Err(Error::invalid("请填写有效的账号和密码"));
        }
        Ok(self)
    }
}

#[derive(Clone)]
pub struct BjutClient {
    pub(crate) config: Config,
    pub(crate) routes: Arc<Routes>,
    pub(crate) connectivity: Connectivity,
    #[cfg(feature = "webvpn")]
    gateway: Option<Arc<GatewayProvider>>,
    #[cfg(feature = "test-support")]
    pub(crate) fixture: Option<transport::Fixture>,
}

impl BjutClient {
    pub fn new(config: Config) -> Result<Self> {
        config.validate()?;
        Ok(Self {
            config,
            routes: Arc::default(),
            connectivity: Connectivity::default(),
            #[cfg(feature = "webvpn")]
            gateway: None,
            #[cfg(feature = "test-support")]
            fixture: None,
        })
    }

    /// Share only network probes and invalidation signals, never application cookies.
    pub fn with_routes(mut self, routes: Arc<Routes>, connectivity: Connectivity) -> Self {
        self.routes = routes;
        self.connectivity = connectivity;
        self
    }
    pub fn network_changed(&self) {
        self.connectivity.network_changed();
    }

    #[cfg(feature = "webvpn")]
    pub fn webvpn(&self) -> webvpn::WebVpn {
        webvpn::WebVpn
    }

    /// Invoked only when allowed by the access policy and direct probing failed.
    #[cfg(feature = "webvpn")]
    pub fn with_gateway_provider<F, Fut>(mut self, provider: F) -> Self
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<webvpn::Session>> + Send + 'static,
    {
        self.gateway = Some(Arc::new(move || Box::pin(provider())));
        self
    }

    #[cfg(feature = "webvpn")]
    pub fn with_webvpn(self, session: webvpn::Session) -> Self {
        self.with_gateway_provider(move || std::future::ready(Ok(session.clone())))
    }

    #[cfg(feature = "test-support")]
    pub fn with_fixture(mut self, fixture: transport::Fixture) -> Self {
        self.fixture = Some(fixture);
        self
    }

    pub fn network(&self) -> crate::network::Network<'_> {
        crate::network::Network(self)
    }

    pub fn my(&self) -> crate::my::My<'_> {
        crate::my::My(self)
    }
    pub fn jwglxt(&self) -> crate::jwglxt::Jwglxt<'_> {
        crate::jwglxt::Jwglxt(self)
    }

    pub(crate) async fn channel(
        &self,
        service: Service,
        owner: Option<&str>,
        seconds: u64,
    ) -> Result<Channel> {
        let guard = self.connectivity.snapshot();
        #[cfg(feature = "test-support")]
        if let Some(fixture) = &self.fixture {
            return Ok(Channel::fixture(fixture.clone())?.bind(guard, self.config.access));
        }
        if service == Service::School {
            let site = &self.config.academic_site;
            if site.origin().ascii_serialization() != campus::SCHOOL {
                let client = if site.host_str().is_some_and(|h| h.ends_with(".bjut.edu.cn")) {
                    let route = self.routes.custom(site, guard.revision).await?;
                    Channel::physical(route, seconds)?
                } else {
                    transport::client(seconds)?
                        .cookie_store(true)
                        .build()?
                        .into()
                };
                guard.check()?;
                return Ok(client.bind(guard, crate::AccessPolicy::DirectOnly));
            }
        }
        let channel = self
            .routes
            .select(
                service,
                guard.revision,
                seconds,
                self.config.access,
                async {
                    guard.check()?;
                    #[cfg(feature = "webvpn")]
                    if let Some(authorize) = &self.gateway {
                        let session = authorize().await?;
                        if owner.is_some_and(|id| session.owner() != id) {
                            if matches!(service, Service::My | Service::Mail) {
                                return Err(Error::new(
                                    409,
                                    "WEBVPN_ACCOUNT",
                                    "WebVPN 已登录其他账号，请切换为直连后登录 MY",
                                ));
                            }
                            return Err(Error::new(
                                403,
                                "WEBVPN_ACCOUNT",
                                "WebVPN 登录账号与当前账号不一致",
                            ));
                        }
                        return session.channel(seconds);
                    }
                    #[cfg(not(feature = "webvpn"))]
                    let _ = owner;
                    Err(campus::requires_gateway())
                },
            )
            .await?;
        guard.check()?;
        Ok(channel.bind(guard, self.config.access))
    }
}
