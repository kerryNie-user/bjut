use super::*;
use std::{collections::BTreeMap, sync::LazyLock};

// Only published releases included in this build may be requested. Neither
// the history nor the request supplies an installer URL or a file path.
static HISTORY: LazyLock<BTreeMap<String, String>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../src/domain/release-notes.json"))
        .expect("invalid release history")
});

pub(super) fn allowed(target: &str) -> bool {
    HISTORY.contains_key(target)
        && matches!((version(target), version(CURRENT)), (Ok(v), Ok(current)) if v < current)
}

pub(super) fn requested(body: &Value, install: bool) -> Result<String> {
    let target = body["version"]
        .as_str()
        .filter(|v| allowed(v))
        .ok_or_else(|| Error::invalid("请选择可回退的历史版本"))?;
    let expected = if install {
        json!({"version":target, "confirm":true})
    } else {
        json!({"version":target})
    };
    if body != &expected {
        return Err(Error::invalid("请重新确认回退版本"));
    }
    Ok(target.to_owned())
}

// VACUUM INTO also copies committed data from the WAL. Never restore a
// snapshot on launch: downgrading the app must not roll back user data.
fn backup(app: &App, target: &str) -> Result<()> {
    let folder = app.updates.folder.join("backups");
    fs::create_dir_all(&folder)?;
    let file = tempfile::NamedTempFile::new_in(&folder)?;
    let path = file.path().to_str().ok_or_else(Error::internal)?;
    app.db.lock().execute("VACUUM INTO ?1", [path])?;
    let copy =
        rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let good: String = copy.query_row("PRAGMA quick_check", [], |row| row.get(0))?;
    if good != "ok" {
        return Err(Error::internal());
    }
    drop(copy);
    file.as_file().sync_all()?;
    file.persist(folder.join(format!("before-{CURRENT}-to-{target}.sqlite")))
        .map_err(|e| e.error)?;
    Ok(())
}

pub(super) async fn install(
    app: &App,
    target: &str,
    launch: impl Future<Output = Result<()>>,
) -> Result<()> {
    if !allowed(target) {
        return Err(invalid());
    }
    let server = app.clone();
    let target = target.to_owned();
    tokio::task::spawn_blocking(move || backup(&server, &target))
        .await
        .map_err(|_| Error::internal())?
        .map_err(|_| Error::conflict("未能备份本机数据库，已取消回退"))?;
    // Older clients understand auto_install but do not know about rollback.
    let automatic = app.updates.state.lock().auto_install;
    if automatic {
        app.updates.edit(|s| s.auto_install = false)?;
    }
    // A rejected or unreadable installer leaves the running release in place.
    let result = launch.await;
    if automatic && result.is_err() {
        app.updates.edit(|s| s.auto_install = true)?;
    }
    result
}
