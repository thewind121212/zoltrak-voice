use aureole_voice::phase::{Phase, PhaseCell};
use aureole_voice::proxy::{self, AppState};
use aureole_voice::supervisor;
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
    let cmd = PathBuf::from(env_or("VIENEU_CMD", format!("{home}/Projects/VieNeu-TTS/run-api.sh")));
    let web = env_or("WEB_DIR", "web/dist".into());

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(2))
        .build()
        .expect("http client");
    let phase = Arc::new(PhaseCell::new(Phase::Starting));
    tokio::spawn(supervisor::run(cmd, upstream.clone(), client.clone(), phase.clone()));

    let app = proxy::router(AppState { client, upstream, phase }).fallback_service(ServeDir::new(&web));
    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await.expect("bind port");
    eprintln!("aureole-voice: http://0.0.0.0:{port} (web: {web})");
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
    eprintln!("aureole-voice: shutting down");
}
