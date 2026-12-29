//! An offline build couples one native service to one authenticated set of UI files.
//! This protects the distributed files, not the bytes the browser must receive.
use axum::{
    body::Bytes,
    http::{StatusCode, Uri, header},
    response::{IntoResponse, Response},
};
use ring::aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, fs, io, path::Path, sync::Arc};
use zeroize::Zeroizing;

const BINDING: &[u8; 64] = include_bytes!(env!("BJUT_UI_BINDING_FILE"));
const PUBLIC: [&str; 4] = [
    "index.html",
    "LICENSE.txt",
    "LICENSE.network.txt",
    "THIRD-PARTY.txt",
];
const MAX_SIZE: u64 = 32 * 1024 * 1024;

#[derive(Clone)]
pub struct Site(Arc<HashMap<String, Bytes>>);

fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "网页资源校验失败，请重新安装同一构建的完整程序",
    )
}

fn read(dir: &Path, name: &str) -> io::Result<Vec<u8>> {
    let path = dir.join(name);
    let info = fs::symlink_metadata(&path)?;
    if !info.is_file() || info.len() > MAX_SIZE {
        return Err(invalid());
    }
    fs::read(path)
}

impl Site {
    pub fn verify_package(dir: &Path) -> io::Result<()> {
        // Never package a stray source map, plaintext bundle or build key.
        for item in fs::read_dir(dir)? {
            let name = item?.file_name();
            let name = name.to_str().ok_or_else(invalid)?;
            if name != "ui.bjut" && !PUBLIC.contains(&name) {
                return Err(invalid());
            }
        }
        Self::load(dir).map(drop)
    }

    pub fn load(dir: &Path) -> io::Result<Self> {
        let mut pack = Zeroizing::new(read(dir, "ui.bjut")?);
        if pack.len() < 12 + AES_256_GCM.tag_len() || Sha256::digest(&*pack)[..] != BINDING[32..] {
            return Err(invalid());
        }
        let (iv, ciphertext) = pack.split_at_mut(12);
        let nonce = Nonce::try_assume_unique_for_key(iv).map_err(|_| invalid())?;
        let key = UnboundKey::new(&AES_256_GCM, &BINDING[..32]).map_err(|_| invalid())?;
        let aad = concat!("BJUT/UI/1/", env!("CARGO_PKG_VERSION"));
        let bytes = LessSafeKey::new(key)
            .open_in_place(nonce, Aad::from(aad.as_bytes()), ciphertext)
            .map_err(|_| invalid())?;
        let files: HashMap<String, String> =
            serde_json::from_slice(bytes).map_err(|_| invalid())?;
        for name in PUBLIC {
            if files.get(name).ok_or_else(invalid)?.as_bytes() != read(dir, name)? {
                return Err(invalid());
            }
        }
        Ok(Self(Arc::new(
            files
                .into_iter()
                .map(|(k, v)| (k, Bytes::from(v)))
                .collect(),
        )))
    }

    pub fn serve(&self, uri: Uri) -> Response {
        let path = uri.path().trim_start_matches('/');
        let (name, mime) = match path {
            "index.html" => (path, "text/html"),
            name if PUBLIC.contains(&name) => (name, "text/plain"),
            name if name.starts_with("assets/") && name.ends_with(".js") => {
                (name, "text/javascript")
            }
            name if name.starts_with("assets/") && name.ends_with(".css") => (name, "text/css"),
            name if name.starts_with("assets/") || name.contains('.') => {
                return StatusCode::NOT_FOUND.into_response();
            }
            _ => ("index.html", "text/html"),
        };
        let Some(body) = self.0.get(name) else {
            return StatusCode::NOT_FOUND.into_response();
        };
        (
            [
                (header::CONTENT_TYPE, format!("{mime}; charset=utf-8")),
                (header::CACHE_CONTROL, "no-store".to_owned()),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_owned()),
            ],
            body.clone(),
        )
            .into_response()
    }
}
