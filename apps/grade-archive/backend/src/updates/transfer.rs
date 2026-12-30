use super::*;
use futures_util::StreamExt;
use manifest::{GITHUB, MAX_MANIFEST};
use reqwest::{Client, Response};
use std::io::Write;

fn unavailable() -> Error {
    Error::new(
        502,
        "UPDATE_NETWORK",
        "暂时无法从 GitHub 获取更新，请稍后重试",
    )
}

async fn get(url: &str, limit: u64, secs: u64) -> Result<Response> {
    // 使用独立客户端，不携带教务、邮箱或学习通的 Cookie。
    let response = Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(secs))
        .user_agent(concat!("BJUT/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|_| unavailable())?
        .get(url)
        .header("Cache-Control", "no-cache")
        .send()
        .await
        .and_then(Response::error_for_status)
        .map_err(|_| unavailable())?;
    if response.content_length().is_some_and(|size| size > limit) {
        return Err(invalid());
    }
    Ok(response)
}

pub async fn check(previous: Option<&str>) -> Result<Signed> {
    let path = match previous {
        None => "latest/download".to_owned(),
        Some(v) if rollback::allowed(v) => format!("download/v{v}"),
        Some(_) => return Err(invalid()),
    };
    let mut resp = get(
        &format!("{GITHUB}/{path}/BJUT-release.json"),
        MAX_MANIFEST as u64,
        45,
    )
    .await?;
    let mut data = vec![];
    while let Some(chunk) = resp.chunk().await.map_err(|_| unavailable())? {
        if data.len() + chunk.len() > MAX_MANIFEST {
            return Err(invalid());
        }
        data.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&data).map_err(|_| invalid())
}

pub async fn download(manager: &Updates, package: &Package) -> Result<()> {
    let mut stream = get(&package.url(), package.asset.size, 900)
        .await?
        .bytes_stream();
    fs::create_dir_all(&manager.folder)?;
    let mut file = tempfile::NamedTempFile::new_in(&manager.folder)?;
    let mut received = 0;
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|_| unavailable())?;
        received += bytes.len() as u64;
        if received > package.asset.size {
            return Err(invalid());
        }
        file.write_all(&bytes)?;
        manager.progress.lock().received = received;
    }
    commit(file, package, &manager.folder)
}

pub(super) fn commit(
    file: tempfile::NamedTempFile,
    package: &Package,
    folder: &Path,
) -> Result<()> {
    file.as_file().sync_all()?;
    package.validate(file.path())?;
    file.persist(folder.join(&package.asset.name))
        .map_err(|e| e.error)?;
    Ok(())
}
