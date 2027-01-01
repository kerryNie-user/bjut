use super::campus::{self, Revision};
use crate::Result;
use std::sync::{
    Arc,
    atomic::{AtomicU64, Ordering},
};

/// Invalidate previously issued authenticated channels when the underlying
/// network or a verified gateway identity changes.
#[derive(Clone, Default)]
pub struct Connectivity {
    network: Arc<AtomicU64>,
    gateway: Arc<AtomicU64>,
}
impl Connectivity {
    pub fn new(network: Arc<AtomicU64>, gateway: Arc<AtomicU64>) -> Self {
        Self { network, gateway }
    }
    pub fn network_changed(&self) {
        self.network.fetch_add(1, Ordering::AcqRel);
    }
    pub fn gateway_changed(&self) {
        self.gateway.fetch_add(1, Ordering::AcqRel);
    }
    pub fn revision(&self) -> Revision {
        (
            self.network.load(Ordering::Acquire),
            self.gateway.load(Ordering::Acquire),
        )
    }
    pub(crate) fn snapshot(&self) -> Snapshot {
        Snapshot {
            source: self.clone(),
            revision: self.revision(),
            check_gateway: true,
        }
    }
    /// Captive portals never depend on a WebVPN session.
    pub(crate) fn portal_snapshot(&self) -> Snapshot {
        Snapshot {
            check_gateway: false,
            ..self.snapshot()
        }
    }
}

#[derive(Clone)]
pub(crate) struct Snapshot {
    source: Connectivity,
    pub revision: Revision,
    check_gateway: bool,
}
impl Snapshot {
    pub fn check(&self) -> Result<()> {
        let active = self.source.revision();
        if active.0 != self.revision.0 || (self.check_gateway && active.1 != self.revision.1) {
            return Err(campus::changed());
        }
        Ok(())
    }
}

#[test]
fn invalidation_covers_both_identity_and_adapter_changes() {
    let c = Connectivity::default();
    let old = c.snapshot();
    c.network_changed();
    assert!(old.check().is_err());
    let old = c.snapshot();
    let portal = c.portal_snapshot();
    c.gateway_changed();
    assert!(old.check().is_err());
    assert!(portal.check().is_ok());
    c.network_changed();
    assert!(portal.check().is_err());
    assert!(c.snapshot().check().is_ok());
}
