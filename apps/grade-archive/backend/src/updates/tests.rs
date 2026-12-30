use super::*;
use crate::tests::{call, fixture};
use manifest::{Asset, target};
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
    assert!(target().is_ok());
}

#[test]
fn only_atomically_replaces_a_verified_download() {
    let dir = tempfile::tempdir().unwrap();
    let data = b"example package";
    let package = Package {
        version: "2.1.0".into(),
        asset: Asset {
            name: format!("BJUT-2.1.0-{}", target().unwrap()),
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
    m.begin(Task::Daily).unwrap();
    assert!(m.begin(Task::Check).is_err());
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
