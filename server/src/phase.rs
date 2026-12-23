use std::sync::atomic::{AtomicU8, Ordering};

/// Lifecycle of the VieNeu child process, as the supervisor last saw it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Phase {
    Starting = 0,
    Ready = 1,
    Down = 2,
}

impl Phase {
    pub fn label(self) -> &'static str {
        match self {
            Phase::Starting => "starting",
            Phase::Ready => "ready",
            Phase::Down => "down",
        }
    }
}

/// Shared between the supervisor (writer) and the proxy (reader).
pub struct PhaseCell(AtomicU8);

impl PhaseCell {
    pub fn new(p: Phase) -> Self {
        Self(AtomicU8::new(p as u8))
    }

    pub fn get(&self) -> Phase {
        match self.0.load(Ordering::Relaxed) {
            0 => Phase::Starting,
            1 => Phase::Ready,
            _ => Phase::Down,
        }
    }

    pub fn set(&self, p: Phase) {
        self.0.store(p as u8, Ordering::Relaxed);
    }
}
