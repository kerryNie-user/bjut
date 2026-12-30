use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use rsa::{
    RsaPublicKey,
    pkcs1v15::{Signature, VerifyingKey},
    pkcs8::DecodePublicKey,
    signature::Verifier,
};
use sha2::{Digest, Sha256};
use std::io::Read;

pub const MAX_MANIFEST: usize = 64 * 1024;
pub const GITHUB: &str = "https://github.com/kerryNie-user/bjut/releases";

#[derive(Clone, Serialize, Deserialize)]
pub struct Signed {
    pub data: String,
    pub signature: String,
}

#[derive(Deserialize)]
struct Release {
    version: String,
    assets: Vec<Asset>,
    #[serde(default)]
    summary: String,
}

#[derive(Clone, Deserialize, PartialEq, Debug)]
pub struct Asset {
    pub name: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Clone, PartialEq, Debug)]
pub struct Package {
    pub version: String,
    pub asset: Asset,
    pub summary: String,
}

pub fn version(value: &str) -> Result<[u32; 3]> {
    let mut parts = value.split('.');
    let mut result = [0; 3];
    for n in &mut result {
        let part = parts.next().ok_or_else(invalid)?;
        *n = part.parse().map_err(|_| invalid())?;
        if n.to_string() != part {
            return Err(invalid());
        }
    }
    if parts.next().is_some() {
        return Err(invalid());
    }
    Ok(result)
}

pub fn target() -> Result<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Ok("macOS-arm64.dmg"),
        ("macos", "x86_64") => Ok("macOS-x64.dmg"),
        ("windows", "x86_64") => Ok("Windows-x64.exe"),
        ("linux", "x86_64") => Ok("Ubuntu-amd64.deb"),
        ("linux", "aarch64") => Ok("Ubuntu-arm64.deb"),
        _ => Err(unsupported()),
    }
}

fn unsupported() -> Error {
    Error::new(404, "UPDATE_PLATFORM", "此版本尚无适用于当前系统的安装包")
}

impl Signed {
    pub fn verify(&self) -> Result<Package> {
        self.verify_with(include_str!("public.pem"))
    }

    pub(super) fn verify_with(&self, pem: &str) -> Result<Package> {
        let bytes = STANDARD.decode(&self.data).map_err(|_| invalid())?;
        let signature = STANDARD.decode(&self.signature).map_err(|_| invalid())?;
        let key = RsaPublicKey::from_public_key_pem(pem).map_err(|_| invalid())?;
        VerifyingKey::<Sha256>::new(key)
            .verify(
                &bytes,
                &Signature::try_from(signature.as_slice()).map_err(|_| invalid())?,
            )
            .map_err(|_| invalid())?;
        let release: Release = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
        version(&release.version)?;
        let name = format!("BJUT-{}-{}", release.version, target()?);
        let mut matches = release.assets.into_iter().filter(|file| file.name == name);
        let asset = matches.next().ok_or_else(unsupported)?;
        if matches.next().is_some()
            || !(1..=512 * 1024 * 1024).contains(&asset.size)
            || asset.sha256.len() != 64
            || !asset.sha256.bytes().all(|v| v.is_ascii_hexdigit())
        {
            return Err(invalid());
        }
        Ok(Package {
            version: release.version,
            asset,
            summary: release.summary.chars().take(320).collect(),
        })
    }
}

impl Package {
    pub fn newer(&self) -> bool {
        version(&self.version).ok() > version(CURRENT).ok()
    }

    pub fn url(&self) -> String {
        format!("{GITHUB}/download/v{}/{}", self.version, self.asset.name)
    }

    pub fn validate(&self, path: &Path) -> Result<()> {
        let meta = fs::symlink_metadata(path).map_err(|_| invalid())?;
        if !meta.is_file() || meta.len() != self.asset.size {
            return Err(invalid());
        }
        let mut f = fs::File::open(path)?.take(self.asset.size + 1);
        let mut h = Sha256::new();
        if std::io::copy(&mut f, &mut h)? != self.asset.size
            || hex::encode(h.finalize()) != self.asset.sha256
        {
            return Err(invalid());
        }
        Ok(())
    }
}
