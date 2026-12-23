//! Keeps one VieNeu server alive behind the proxy: reuse one that already
//! answers, otherwise start `run-api.sh` and restart it with backoff.

use crate::phase::{Phase, PhaseCell};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::process::Command;
use tokio::time::sleep;

/// 1 s, 2 s, 4 s … capped at 30 s.
pub fn backoff(attempt: u32) -> Duration {
    Duration::from_secs(1u64.checked_shl(attempt).unwrap_or(u64::MAX).min(30))
}

/// The child must not inherit our PORT/HOST: run-api.sh reads PORT, and
/// Python would then fight us for 8020. Dropping the Child kills it.
pub fn command(cmd: &Path) -> Command {
    let mut c = Command::new(cmd);
    c.env_remove("PORT").env_remove("HOST").kill_on_drop(true);
    c
}

async fn healthy(client: &reqwest::Client, upstream: &str) -> bool {
    let req = client.get(format!("{upstream}/health")).timeout(Duration::from_secs(2));
    matches!(req.send().await, Ok(r) if r.status().is_success())
}

pub async fn run(cmd: PathBuf, upstream: String, client: reqwest::Client, phase: Arc<PhaseCell>) {
    let mut attempt = 0;
    loop {
        // An engine we did not start (by hand, or left from an earlier run): use it, never kill it.
        if healthy(&client, &upstream).await {
            phase.set(Phase::Ready);
            eprintln!("vieneu: using the engine already at {upstream}");
            while healthy(&client, &upstream).await {
                sleep(Duration::from_secs(5)).await;
            }
            eprintln!("vieneu: {upstream} stopped answering");
        }

        phase.set(Phase::Starting);
        eprintln!("vieneu: starting {}", cmd.display());
        let mut child = match command(&cmd).spawn() {
            Ok(c) => c,
            Err(e) => {
                phase.set(Phase::Down);
                eprintln!("vieneu: cannot start {}: {e}; retry in {:?}", cmd.display(), backoff(attempt));
                sleep(backoff(attempt)).await;
                attempt += 1;
                continue;
            }
        };
        let status = loop {
            tokio::select! {
                st = child.wait() => break st,
                _ = sleep(Duration::from_secs(1)) => {
                    // ponytail: readiness only; a hung-but-alive engine is not detected.
                    if phase.get() != Phase::Ready && healthy(&client, &upstream).await {
                        phase.set(Phase::Ready);
                        attempt = 0;
                        eprintln!("vieneu: ready");
                    }
                }
            }
        };
        phase.set(Phase::Down);
        eprintln!("vieneu: exited ({status:?}); restart in {:?}", backoff(attempt));
        sleep(backoff(attempt)).await;
        attempt += 1;
    }
}

/// Docker mode (VIENEU_CMD=""): the engine lives in another container, so only
/// track its health. Starting until it first answers, then Ready/Down.
pub async fn watch(upstream: String, client: reqwest::Client, phase: Arc<PhaseCell>) {
    loop {
        if healthy(&client, &upstream).await {
            if phase.get() != Phase::Ready {
                eprintln!("vieneu: ready at {upstream}");
            }
            phase.set(Phase::Ready);
        } else if phase.get() == Phase::Ready {
            eprintln!("vieneu: {upstream} stopped answering");
            phase.set(Phase::Down);
        }
        sleep(Duration::from_secs(1)).await;
    }
}
