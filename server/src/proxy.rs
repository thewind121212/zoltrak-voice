//! Allow-listed, streaming proxy to the VieNeu OpenAI-compatible server.
//! Only speech, voice list, model list and health are reachable; voice
//! enrollment (POST /v1/voices) and everything else is 404.

use crate::phase::{Phase, PhaseCell};
use axum::body::{Body, Bytes};
use axum::extract::{DefaultBodyLimit, State};
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get, post};
use axum::{Json, Router};
use serde_json::json;
use std::sync::Arc;

const BODY_LIMIT: usize = 64 * 1024;
const PASS_HEADERS: [&str; 6] = [
    "content-type",
    "x-request-id",
    "x-sample-rate",
    "x-vieneu-ignored",
    "retry-after",
    "cache-control",
];

#[derive(Clone)]
pub struct AppState {
    pub client: reqwest::Client,
    /// Base URL without a trailing slash, e.g. `http://127.0.0.1:8010`.
    pub upstream: String,
    pub phase: Arc<PhaseCell>,
}

pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/v1/audio/speech", post(speech).fallback(not_found))
        .route("/v1/voices", get(pass_get).fallback(not_found))
        .route("/v1/models", get(pass_get).fallback(not_found))
        .route("/health", get(health).fallback(not_found))
        .route("/v1/{*rest}", any(not_found))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
        .with_state(state)
}

async fn not_found() -> StatusCode {
    StatusCode::NOT_FOUND
}

async fn speech(State(s): State<AppState>, headers: HeaderMap, body: Bytes) -> Response {
    let ct = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/json");
    let req = s
        .client
        .post(format!("{}/v1/audio/speech", s.upstream))
        .header(header::CONTENT_TYPE, ct)
        .body(body);
    forward(&s, req).await
}

async fn pass_get(State(s): State<AppState>, uri: axum::http::Uri) -> Response {
    forward(&s, s.client.request(Method::GET, format!("{}{}", s.upstream, uri.path()))).await
}

/// Send upstream and stream the answer back with its status and the
/// allow-listed headers. Dropping the returned body drops the upstream
/// response, which closes the connection and frees VieNeu's stream slot.
async fn forward(s: &AppState, req: reqwest::RequestBuilder) -> Response {
    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) => return unavailable(s, &e),
    };
    let mut out = Response::builder().status(resp.status().as_u16());
    for name in PASS_HEADERS {
        if let Some(v) = resp.headers().get(name) {
            out = out.header(name, v.as_bytes());
        }
    }
    out.body(Body::from_stream(resp.bytes_stream()))
        .unwrap_or_else(|_| StatusCode::BAD_GATEWAY.into_response())
}

async fn health(State(s): State<AppState>) -> Response {
    let resp = match s.client.get(format!("{}/health", s.upstream)).send().await {
        Ok(r) => r,
        Err(e) => return unavailable(&s, &e),
    };
    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let bytes = resp.bytes().await.unwrap_or_default();
    let mut body: serde_json::Value = serde_json::from_slice(&bytes).unwrap_or(json!({}));
    // Upstream answered, so the engine is reachable whatever the supervisor last saw.
    body["proxy"] = json!(Phase::Ready.label());
    (status, Json(body)).into_response()
}

fn unavailable(s: &AppState, e: &reqwest::Error) -> Response {
    let body = json!({
        "error": format!("voice engine unreachable: {e}"),
        "proxy": s.phase.get().label(),
    });
    (StatusCode::SERVICE_UNAVAILABLE, Json(body)).into_response()
}
