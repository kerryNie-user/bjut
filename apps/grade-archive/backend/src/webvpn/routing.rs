use super::connection::{self, Status};
use crate::{
    App, Result, Value, json,
    transport::campus::{Revision, Service, changed},
};
use bjut_sdk::webvpn::fallback_links;
pub(super) fn revision(app: &App) -> Revision {
    (app.network.revision(), app.webvpn.generation())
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
        return Err(changed().into());
    }
    let links = fallback_links(
        groups
            .into_iter()
            .zip(paths)
            .map(|(service, path)| (service, path.is_some())),
    )?;
    Ok(json!(links))
}
