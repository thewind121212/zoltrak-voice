use zoltrak_voice::phase::{Phase, PhaseCell};
use zoltrak_voice::proxy::{self, AppState};
use zoltrak_voice::supervisor;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::signal::unix::{SignalKind, signal};
use tower_http::services::ServeDir;

fn env_or(key: &str, default: String) -> String {
    std::env::var(key).unwrap_or(default)
}

#[tokio::main]
async fn main() {
    let home = std::env::var("HOME").unwrap_or_default();
    let port: u16 = env_or("PORT", "8020".into()).parse().expect("PORT must be a port number");
    let upstream = env_or("VIENEU_URL", "http://127.0.0.1:8010".into()).trim_end_matches('/').to_string();
    // Empty VIENEU_CMD = the engine is managed elsewhere (docker compose): watch it, never spawn.
    let cmd = env_or("VIENEU_CMD", format!("{home}/Projects/VieNeu-TTS/run-api.sh"));
    let web = env_or("WEB_DIR", "web/dist".into());

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(2))
        .build()
        .expect("http client");
    let phase = Arc::new(PhaseCell::new(Phase::Starting));
    if cmd.is_empty() {
        tokio::spawn(supervisor::watch(upstream.clone(), client.clone(), phase.clone()));
    } else {
        tokio::spawn(supervisor::run(PathBuf::from(cmd), upstream.clone(), client.clone(), phase.clone()));
    }

    let app = proxy::router(AppState { client, upstream, phase }).fallback_service(ServeDir::new(&web));
    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await.expect("bind port");
    eprintln!("zoltrak-voice: http://0.0.0.0:{port} (web: {web})");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown())
        .await
        .expect("server");
    // Returning drops the runtime and the supervisor task with it; kill_on_drop stops Python.
}

async fn shutdown() {
    let mut term = signal(SignalKind::terminate()).expect("SIGTERM handler");
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = term.recv() => {}
    }
    eprintln!("zoltrak-voice: shutting down");
}
