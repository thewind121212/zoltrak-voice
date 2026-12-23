use aureole_voice::phase::{Phase, PhaseCell};
use aureole_voice::proxy::{AppState, router};
use axum::body::{Body, Bytes};
use axum::http::{HeaderMap, StatusCode};
use axum::response::Response;
use axum::routing::{get, post};
use axum::Router;
use futures_util::StreamExt;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

async fn spawn(app: Router) -> SocketAddr {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    addr
}

async fn proxy(upstream: String, phase: Phase) -> String {
    let state = AppState {
        client: reqwest::Client::new(),
        upstream,
        phase: Arc::new(PhaseCell::new(phase)),
    };
    format!("http://{}", spawn(router(state)).await)
}

async fn proxy_to(fake: Router) -> String {
    let up = spawn(fake).await;
    proxy(format!("http://{up}"), Phase::Ready).await
}

fn json(b: &[u8]) -> serde_json::Value {
    serde_json::from_slice(b).unwrap()
}

#[tokio::test]
async fn post_voices_is_404() {
    let hits = Arc::new(AtomicUsize::new(0));
    let h = hits.clone();
    let fake = Router::new().fallback(move || {
        h.fetch_add(1, Ordering::SeqCst);
        async { "upstream" }
    });
    let base = proxy_to(fake).await;
    let c = reqwest::Client::new();
    let r = c.post(format!("{base}/v1/voices")).body("x").send().await.unwrap();
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
    let r = c.put(format!("{base}/v1/audio/speech")).body("{}").send().await.unwrap();
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
    let r = c.get(format!("{base}/v1/anything")).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::NOT_FOUND);
    assert_eq!(hits.load(Ordering::SeqCst), 0, "blocked routes must never reach upstream");
}

#[tokio::test]
async fn speech_forwards_body_bytes_exactly() {
    let seen_ct = Arc::new(Mutex::new(String::new()));
    let s = seen_ct.clone();
    let fake = Router::new().route(
        "/v1/audio/speech",
        post(move |h: HeaderMap, body: Bytes| async move {
            *s.lock().unwrap() = h["content-type"].to_str().unwrap().to_string();
            body
        }),
    );
    let base = proxy_to(fake).await;
    let sent = r#"{"input":"Xin chào 🦜 ạ","voice":"Ngọc Huyền"}"#;
    let r = reqwest::Client::new()
        .post(format!("{base}/v1/audio/speech"))
        .header("content-type", "application/json")
        .body(sent)
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(r.bytes().await.unwrap(), sent.as_bytes());
    assert_eq!(*seen_ct.lock().unwrap(), "application/json");
}

#[tokio::test]
async fn speech_streams_and_keeps_headers() {
    let fake = Router::new().route(
        "/v1/audio/speech",
        post(|| async {
            let chunks = futures_util::stream::iter(
                ["aa", "bb", "cc"].map(|c| Ok::<_, std::io::Error>(Bytes::from(c))),
            );
            Response::builder()
                .header("content-type", "audio/pcm")
                .header("x-request-id", "spk-1")
                .header("x-sample-rate", "48000")
                .header("x-vieneu-ignored", "speed")
                .header("x-internal", "nope")
                .body(Body::from_stream(chunks))
                .unwrap()
        }),
    );
    let base = proxy_to(fake).await;
    let r = reqwest::Client::new()
        .post(format!("{base}/v1/audio/speech"))
        .body("{}")
        .send()
        .await
        .unwrap();
    let h = r.headers().clone();
    assert_eq!(h["content-type"], "audio/pcm");
    assert_eq!(h["x-request-id"], "spk-1");
    assert_eq!(h["x-sample-rate"], "48000");
    assert_eq!(h["x-vieneu-ignored"], "speed");
    assert!(h.get("x-internal").is_none(), "only allow-listed headers pass");
    assert_eq!(r.bytes().await.unwrap(), "aabbcc");
}

#[tokio::test]
async fn speech_passes_429_and_retry_after() {
    let fake = Router::new().route(
        "/v1/audio/speech",
        post(|| async {
            Response::builder()
                .status(429)
                .header("retry-after", "7")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"detail":"busy"}"#))
                .unwrap()
        }),
    );
    let base = proxy_to(fake).await;
    let r = reqwest::Client::new()
        .post(format!("{base}/v1/audio/speech"))
        .body("{}")
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(r.headers()["retry-after"], "7");
    assert_eq!(r.bytes().await.unwrap(), r#"{"detail":"busy"}"#);
}

#[tokio::test]
async fn voices_and_models_pass_through() {
    let fake = Router::new()
        .route("/v1/voices", get(|| async { r#"{"object":"list","data":[1]}"# }))
        .route("/v1/models", get(|| async { r#"{"object":"list","data":[2]}"# }));
    let base = proxy_to(fake).await;
    let c = reqwest::Client::new();
    let v = c.get(format!("{base}/v1/voices")).send().await.unwrap();
    assert_eq!(v.bytes().await.unwrap(), r#"{"object":"list","data":[1]}"#);
    let m = c.get(format!("{base}/v1/models")).send().await.unwrap();
    assert_eq!(m.bytes().await.unwrap(), r#"{"object":"list","data":[2]}"#);
}

#[tokio::test]
async fn health_adds_proxy_ready() {
    let fake = Router::new().route("/health", get(|| async { r#"{"status":"ok","active":1}"# }));
    let base = proxy_to(fake).await;
    let r = reqwest::get(format!("{base}/health")).await.unwrap();
    assert_eq!(r.status(), StatusCode::OK);
    let j = json(&r.bytes().await.unwrap());
    assert_eq!(j["active"], 1);
    assert_eq!(j["proxy"], "ready");
}

#[tokio::test]
async fn unreachable_upstream_is_503_with_phase() {
    let closed = {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        l.local_addr().unwrap()
    }; // listener dropped: nothing listens here now
    let base = proxy(format!("http://{closed}"), Phase::Starting).await;
    let c = reqwest::Client::new();
    let r = c.post(format!("{base}/v1/audio/speech")).body("{}").send().await.unwrap();
    assert_eq!(r.status(), StatusCode::SERVICE_UNAVAILABLE);
    let j = json(&r.bytes().await.unwrap());
    assert_eq!(j["proxy"], "starting");
    assert!(j["error"].is_string());
    let r = c.get(format!("{base}/health")).send().await.unwrap();
    assert_eq!(r.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(json(&r.bytes().await.unwrap())["proxy"], "starting");
}

#[tokio::test]
async fn oversized_body_is_413() {
    let hits = Arc::new(AtomicUsize::new(0));
    let h = hits.clone();
    let fake = Router::new().route(
        "/v1/audio/speech",
        post(move || {
            h.fetch_add(1, Ordering::SeqCst);
            async { "ok" }
        }),
    );
    let base = proxy_to(fake).await;
    let r = reqwest::Client::new()
        .post(format!("{base}/v1/audio/speech"))
        .body(vec![b'a'; 65537])
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(hits.load(Ordering::SeqCst), 0);
}

struct DropFlag(Arc<AtomicBool>);
impl Drop for DropFlag {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

#[tokio::test]
async fn abort_drops_upstream() {
    let dropped = Arc::new(AtomicBool::new(false));
    let d = dropped.clone();
    let fake = Router::new().route(
        "/v1/audio/speech",
        post(move || {
            let guard = DropFlag(d.clone());
            async move {
                let endless = futures_util::stream::unfold((), |_| async {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                    Some((Ok::<_, std::io::Error>(Bytes::from_static(b"ab")), ()))
                })
                .map(move |x| {
                    let _keep = &guard;
                    x
                });
                Body::from_stream(endless)
            }
        }),
    );
    let base = proxy_to(fake).await;
    let mut r = reqwest::Client::new()
        .post(format!("{base}/v1/audio/speech"))
        .body("{}")
        .send()
        .await
        .unwrap();
    assert!(r.chunk().await.unwrap().is_some());
    drop(r);
    for _ in 0..100 {
        if dropped.load(Ordering::SeqCst) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("upstream stream still alive 1 s after the client went away");
}
