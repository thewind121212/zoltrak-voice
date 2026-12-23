use aureole_voice::supervisor::{backoff, command};
use std::os::unix::fs::PermissionsExt;
use std::time::Duration;

#[test]
fn backoff_doubles_then_caps() {
    assert_eq!(backoff(0), Duration::from_secs(1));
    assert_eq!(backoff(1), Duration::from_secs(2));
    assert_eq!(backoff(4), Duration::from_secs(16));
    assert_eq!(backoff(5), Duration::from_secs(30));
    assert_eq!(backoff(40), Duration::from_secs(30));
}

#[tokio::test]
async fn command_strips_port_and_host() {
    // The Rust server runs with PORT=8020; run-api.sh would hand that to
    // Python, which would then fight Rust for 8020.
    // SAFETY: only this test in this binary touches the environment.
    unsafe {
        std::env::set_var("PORT", "8020");
        std::env::set_var("HOST", "0.0.0.0");
    }
    let script = std::env::temp_dir().join(format!("aureole-env-{}.sh", std::process::id()));
    std::fs::write(&script, "#!/bin/sh\necho \"${PORT-unset}|${HOST-unset}\"\n").unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let out = command(&script).output().await.unwrap();
    std::fs::remove_file(&script).ok();
    assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "unset|unset");
}
