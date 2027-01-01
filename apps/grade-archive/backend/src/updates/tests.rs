use super::*;
use crate::tests::{call, fixture};
use manifest::{Asset, target_for};
use std::io::Write;

#[test]
fn compares_versions_as_numbers_and_rejects_paths() {
    assert!(version("0.10.0").unwrap() > version("0.9.20").unwrap());
    for name in [
        "1",
        "1.02.0",
        "2.0.0/other",
        "2.1.2-alpha",
        "11.0.4.0",
        "-1.0.0",
        "+2.1.1",
    ] {
        assert!(version(name).is_err());
    }
}

#[test]
fn only_supported_desktops_receive_native_updates() {
    assert_eq!(target_for("macos", "aarch64").unwrap(), "macOS-arm64.dmg");
    assert_eq!(target_for("windows", "x86_64").unwrap(), "Windows-x64.exe");
    for (os, arch) in [
        ("linux", "x86_64"),
        ("linux", "aarch64"),
        ("macos", "x86_64"),
        ("windows", "aarch64"),
    ] {
        assert!(target_for(os, arch).is_err());
    }
}

#[test]
fn only_atomically_replaces_a_verified_download() {
    let dir = tempfile::tempdir().unwrap();
    let data = b"example package";
    let package = Package {
        version: "2.1.0".into(),
        summary: String::new(),
        asset: Asset {
            name: "BJUT-2.1.0-macOS-arm64.dmg".into(),
            size: data.len() as u64,
            sha256: crate::digest(data),
        },
    };
    let path = dir.path().join(&package.asset.name);
    let put = |bytes: &[u8]| {
        let mut file = tempfile::NamedTempFile::new_in(dir.path()).unwrap();
        file.write_all(bytes).unwrap();
        transfer::commit(file, &package, dir.path())
    };
    put(data).unwrap();
    for bad in [
        b"not the package".as_slice(),
        b"broken",
        b"example package with more data",
    ] {
        assert!(put(bad).is_err());
        assert_eq!(fs::read(&path).unwrap(), data);
    }
    fs::write(&path, b"not the package").unwrap();
    assert!(package.validate(&path).is_err());
    assert!(
        package
            .url()
            .starts_with("https://github.com/kerryNie-user/bjut/releases/download/v2.1.0/")
    );
}

#[test]
fn rejects_unsigned_metadata_and_persists_install_preference() {
    let dir = tempfile::tempdir().unwrap();
    let m = Updates::new(dir.path().into());
    let forged = Signed {
        data: "e30=".into(),
        signature: "e30=".into(),
    };
    assert!(m.accept(forged).is_err());
    m.begin(Task::Daily, "").unwrap();
    assert!(m.begin(Task::Check, "").is_err());
    m.finish(Err(invalid()));
    assert_eq!(m.view()["phase"], "idle");
    assert!(m.view()["error"].is_string());
    assert_eq!(m.view()["autoInstall"], false);
    m.edit(|s| s.auto_install = true).unwrap();
    let next = Updates::new(dir.path().into());
    assert_eq!(next.view()["autoInstall"], true);
    assert_eq!(next.view()["current"], CURRENT);
}

#[tokio::test]
async fn cannot_install_an_arbitrary_file_or_start_an_empty_download() {
    let (_dir, app) = fixture();
    assert_eq!(
        call(&app, "/api/updates", "GET", json!({})).await.1["phase"],
        "idle"
    );
    assert_eq!(
        call(
            &app,
            "/api/updates/install",
            "POST",
            json!({"path":"anything","version":"9.0.0"})
        )
        .await
        .0,
        409
    );
    assert_eq!(
        call(&app, "/api/updates/download", "POST", json!({}))
            .await
            .0,
        409
    );
}

#[test]
#[ignore = "local release packages only"]
fn signed_release_matches_local_installer() {
    let folder = PathBuf::from(std::env::var_os("BJUT_PACKAGE_DIR").unwrap());
    let signed: Signed =
        serde_json::from_slice(&fs::read(folder.join("BJUT-release.json")).unwrap()).unwrap();
    let p = signed.verify().unwrap();
    assert_eq!(p.version, CURRENT);
    p.validate(&folder.join(&p.asset.name)).unwrap();
    let mut damaged = signed.clone();
    damaged.data.replace_range(4..6, "AT");
    assert!(damaged.verify().is_err());
}

#[tokio::test]
async fn rollback_accepts_only_known_older_targets_and_requires_confirmation() {
    let (_dir, app) = fixture();
    let download = "/api/updates/rollback/download";
    let install = "/api/updates/rollback/install";
    assert!(rollback::allowed("0.6.1"));
    for body in [
        json!({"version":CURRENT}),
        json!({"version":"99.0.0"}),
        json!({"version":"0.1.2"}),
        json!({"version":"0.6.1/../other"}),
        json!({"version":"0.6.1","url":"file:///example"}),
    ] {
        assert_eq!(call(&app, download, "POST", body).await.0, 400);
    }
    for body in [
        json!({"version":"0.6.1"}),
        json!({"version":"0.6.1","confirm":false}),
    ] {
        assert_eq!(call(&app, install, "POST", body).await.0, 400);
    }
    let confirmed = json!({"version":"0.6.1","confirm":true});
    assert_eq!(call(&app, install, "POST", confirmed).await.0, 409);
    app.updates.begin(Task::DownloadPrevious, "0.6.1").unwrap();
    let status = app.updates.view();
    assert_eq!(status["rollbackTarget"], "0.6.1");
    assert_eq!(status["phase"], "downloading");
    assert!(status["ready"].is_null());
    assert_eq!(
        call(&app, download, "POST", json!({"version":"0.6.0"}))
            .await
            .0,
        409
    );
    assert_eq!(
        call(
            &app,
            "/api/updates/automatic",
            "POST",
            json!({"enabled":true})
        )
        .await
        .0,
        409
    );
}

#[tokio::test]
async fn rollback_snapshots_wal_data_before_disabling_auto_install() {
    let (_dir, app) = fixture();
    app.db.set("test.entry", "before").unwrap();
    app.updates.edit(|s| s.auto_install = true).unwrap();
    let path = app.updates.folder.join("backups");
    fs::write(&path, b"not a folder").unwrap();
    assert!(
        rollback::install(&app, "0.6.1", async { panic!("backup failed") })
            .await
            .is_err()
    );
    assert_eq!(app.updates.view()["autoInstall"], true);
    fs::remove_file(&path).unwrap();
    assert!(
        rollback::install(&app, "0.6.1", async {
            assert_eq!(app.updates.view()["autoInstall"], false);
            Err(Error::internal())
        })
        .await
        .is_err()
    );
    assert_eq!(app.updates.view()["autoInstall"], true);
    rollback::install(&app, "0.6.1", async { Ok(()) })
        .await
        .unwrap();
    app.db.set("test.entry", "after").unwrap();
    let copy =
        rusqlite::Connection::open(path.join(format!("before-{CURRENT}-to-0.6.1.sqlite"))).unwrap();
    assert_eq!(
        crate::db::get(&copy, "test.entry").unwrap().as_deref(),
        Some("before")
    );
    assert_eq!(app.db.get("test.entry").unwrap().as_deref(), Some("after"));
    let reloaded = Updates::new(app.updates.folder.clone());
    assert_eq!(reloaded.view()["autoInstall"], false);
}

#[test]
#[ignore = "local release packages only"]
fn signed_previous_release_is_offline_only_in_its_own_slot() {
    let source = PathBuf::from(std::env::var_os("BJUT_PACKAGE_DIR").unwrap());
    let dir = tempfile::tempdir().unwrap();
    let target = "0.6.1";
    let signed: Signed =
        serde_json::from_slice(&fs::read(source.join("manifests/BJUT-0.6.1.json")).unwrap())
            .unwrap();
    let package = signed.verify().unwrap();
    let path = dir.path().join(&package.asset.name);
    fs::copy(source.join(&package.asset.name), &path).unwrap();
    save(
        dir.path(),
        &Saved {
            rollback: Some(signed),
            ..Saved::default()
        },
    )
    .unwrap();
    let m = Updates::new(dir.path().to_owned());
    assert_eq!(m.view()["rollbackReady"], target);
    assert!(m.view()["ready"].is_null());
    assert!(m.verified(Channel::Upgrade, target).is_err());
    assert!(m.verified(Channel::Previous, "0.6.0").is_err());
    assert_eq!(m.verified(Channel::Previous, target).unwrap(), path);
    fs::write(&path, b"incorrect package").unwrap();
    assert!(m.verified(Channel::Previous, target).is_err());
    assert!(m.view()["rollbackReady"].is_null());
}
