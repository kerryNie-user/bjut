//! Independent clients for Beijing University of Technology campus services.
#![forbid(unsafe_op_in_unsafe_fn)]

use serde_json::{Value, json};
macro_rules! re {
    ($pattern:literal) => {{
        static RE: std::sync::LazyLock<regex::Regex> =
            std::sync::LazyLock::new(|| regex::Regex::new($pattern).expect("regex"));
        &*RE
    }};
}

pub mod client;
pub mod config;
pub use client::{BjutClient, Credentials};
pub mod error;
pub mod jwglxt;
pub mod my;
pub mod network;
pub mod transport;
#[cfg(feature = "webvpn")]
pub mod webvpn;
pub use config::{AccessPolicy, Config};

pub use error::{Error, ErrorKind, Result};

fn digest(data: impl AsRef<[u8]>) -> String {
    use sha2::Digest;
    hex::encode(sha2::Sha256::digest(data))
}
