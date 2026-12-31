//! Route decisions are made before login. Never retry an HTTP operation on a
//! different path: an upstream timeout does not tell us whether it committed.
use super::{
    connection::{self, Status},
    gateway_url,
};
use crate::{
    App, Error, Result, Value, json,
    transport::{
        Route,
        campus::{Revision, Service, changed},
    },
};
use url::Url;
pub(super) fn revision(app: &App) -> Revision {
    (app.network.revision(), app.webvpn.generation())
}

pub(super) enum Path {
    Physical(Route),
    Gateway,
}

async fn select_path(
    route: Option<Route>,
    vpn_available: impl Future<Output = Result<bool>>,
) -> Result<Path> {
    if let Some(route) = route {
        return Ok(Path::Physical(route));
    }
    // Client::via verifies the ticket and owner before the first HTTP operation.
    if vpn_available.await? {
        Ok(Path::Gateway)
    } else {
        Err(super::direct_error(Error::remote()))
    }
}

pub(super) async fn choose(app: &App, owner: &str, service: Service) -> Result<Path> {
    let rev = revision(app);
    let route = app.campus_routes.direct(service, rev).await;
    let path = select_path(route, connection::enabled(app, owner)).await;
    if revision(app) != rev {
        return Err(changed());
    }
    path
}
pub(super) async fn links(app: &App) -> Result<Value> {
    let rev = revision(app);
    let owner = app.db.username()?;
    if owner.is_empty() || connection::check(app).await? != Status::Connected {
        return Ok(json!({}));
    }
    let groups = Service::ALL;
    let paths = futures_util::future::join_all(
        groups
            .iter()
            .map(|&service| app.campus_routes.direct(service, rev)),
    )
    .await;
    if revision(app) != rev || app.db.username()? != owner {
        return Err(changed());
    }
    fallback_links(
        groups
            .into_iter()
            .zip(paths)
            .map(|(service, path)| (service, path.is_some())),
    )
}

fn fallback_links(paths: impl IntoIterator<Item = (Service, bool)>) -> Result<Value> {
    let mut links = json!({});
    for (service, reachable) in paths {
        if !reachable {
            for &origin in service.origins() {
                links[origin] = json!(gateway_url(&Url::parse(origin)?)?.as_str());
            }
        }
    }
    Ok(links)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        transport::{Interface, campus},
        webvpn::{GATEWAY, SERVICES},
    };
    #[tokio::test]
    async fn a_reachable_school_site_never_opens_the_vpn_vault() {
        let route = Route::resolve(
            Interface::loopback(),
            &[Url::parse("http://192.0.2.1/").unwrap()],
        )
        .await
        .unwrap();
        let path = select_path(Some(route), async { panic!("unexpected vault read") }).await;
        assert!(matches!(path, Ok(Path::Physical(_))));
        assert!(matches!(
            select_path(None, async { Ok(true) }).await,
            Ok(Path::Gateway)
        ));
        assert_eq!(
            select_path(None, async { Ok(false) })
                .await
                .err()
                .unwrap()
                .code,
            "WEBVPN_REQUIRED"
        );
        assert_eq!(
            select_path(None, async { Err(changed()) })
                .await
                .err()
                .unwrap()
                .code,
            "NETWORK_CHANGED"
        );
    }
    #[test]
    fn a_mixed_network_only_rewrites_unreachable_services() {
        let links = fallback_links([
            (Service::School, false),
            (Service::Billing, false),
            (Service::My, true),
            (Service::Mail, true),
        ])
        .unwrap();
        assert_eq!(links.as_object().unwrap().len(), 2);
        for origin in [campus::SCHOOL, campus::BILLING] {
            let gateway = Url::parse(links[origin].as_str().unwrap()).unwrap();
            assert_eq!(gateway.origin().ascii_serialization(), GATEWAY);
            assert_eq!(
                super::super::logical(&gateway)
                    .unwrap()
                    .origin()
                    .ascii_serialization(),
                origin
            );
        }
        let my = fallback_links([(Service::My, false)]).unwrap();
        assert!(my[campus::MY].is_string() && my[campus::CAS].is_string());
        assert_eq!(fallback_links([(Service::My, true)]).unwrap(), json!({}));
    }

    #[test]
    fn every_supported_school_site_has_exactly_one_route() {
        let mut direct: Vec<_> = Service::ALL
            .into_iter()
            .flat_map(|service| service.origins().iter().copied())
            .collect();
        let mut gateways: Vec<_> = SERVICES.iter().map(|site| site.0).collect();
        direct.sort_unstable();
        gateways.sort_unstable();
        assert_eq!(direct, gateways);
        direct.dedup();
        assert_eq!(direct.len(), SERVICES.len());
    }
}

#[tokio::test]
#[ignore = "requires campus network, no credentials"]
async fn physical_public_services() {
    let (dir, app) = crate::tests::fixture();
    let _keep = dir;
    let mut unavailable = Vec::new();
    for service in Service::ALL {
        let route = app.campus_routes.direct(service, revision(&app)).await;
        eprintln!("{service:?} DNS + TLS: {}", route.is_some());
        let Some(route) = route else {
            unavailable.push(service);
            let urls = service
                .origins()
                .iter()
                .map(|s| Url::parse(s).unwrap())
                .collect::<Vec<_>>();
            let adapters = crate::platform::interfaces(false).await.unwrap();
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
            let http = super::Client::physical(route, 10).unwrap();
            let response = http.send(http.get(url.clone())).await.unwrap();
            assert_eq!(response.url(), &url);
            assert!(response.status().is_success(), "HTTP {}", response.status());
            assert!(response.text().await.unwrap().contains("yhm"));
        }
    }
    let url = Url::parse(crate::network::portal::CAMPUS).unwrap();
    let portal = crate::transport::portal(url, None)
        .await
        .is_ok_and(|r| !r.status().is_server_error());
    eprintln!("Campus login page: {portal}");
    assert!(
        unavailable.is_empty() && portal,
        "unavailable: {unavailable:?}, portal: {portal}"
    );
}
