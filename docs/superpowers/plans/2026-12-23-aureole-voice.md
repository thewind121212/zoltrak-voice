# Aureole Voice Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One Rust server on :8020 that serves an Aureole-styled Astro page (voice lab, API docs, voice list) and proxies an OpenAI-format TTS API to a supervised VieNeu Python process locked at 4 streams.

**Architecture:** `server/` is a Rust crate: an axum router with an explicit route allow-list that streams responses from VieNeu (`127.0.0.1:8010`), a supervisor task that starts and restarts `run-api.sh`, and `ServeDir` for `web/dist`. `web/` is a static Astro site; browser logic lives in small TS modules under `web/src/scripts/`, and the pure ones get `node --test` tests.

**Tech Stack:** Rust 1.95 (Homebrew), axum 0.8, tokio 1, reqwest 0.13 (`stream`), tower-http 0.7 (`fs`), futures-util, serde_json. Astro 7.5, TypeScript, `@fontsource-variable/outfit`, `@fontsource-variable/inter`, `lucide-static`, Node 25 (`node --test` runs `.ts` directly).

**Spec:** `docs/superpowers/specs/2026-12-23-aureole-voice-design.md`

## Global Constraints

- Rust listens on `0.0.0.0:${PORT:-8020}`. Upstream is `${VIENEU_URL:-http://127.0.0.1:8010}`. Command is `${VIENEU_CMD:-$HOME/Projects/VieNeu-TTS/run-api.sh}`. Static dir is `${WEB_DIR:-web/dist}`.
- Allowed routes, nothing else: `POST /v1/audio/speech`, `GET /v1/voices`, `GET /v1/models`, `GET /health`. Every other method or path under `/v1`, including `POST /v1/voices`, returns **404**.
- Request body limit is **64 KB** (65536 bytes); a larger body gets 413.
- Forwarded response headers: `content-type`, `x-request-id`, `x-sample-rate`, `x-vieneu-ignored`, `retry-after`, `cache-control`. The status code passes through unchanged.
- An unreachable upstream returns **503** JSON `{"error": "...", "proxy": "<phase>"}`, where phase is `"starting" | "ready" | "down"`.
- The child process environment must not contain `PORT` or `HOST`.
- Audio is 48000 Hz, mono, s16le (`response_format: "pcm"`).
- UI text limit is 2000 characters. The default voice is `Ngọc Huyền`. 4 capacity dots. `/health` polls every 2 s only while the tab is visible.
- Docs examples use base URL `http://10.10.0.27:8020`, defined once in `web/src/config.ts`.
- Styling values are copied verbatim from Aureole `src/styles/abstracts/_tokens.scss` (repo `thewind121212/aureole`; a local clone is at `/private/tmp/claude-501/s/769449360761/scratchpad/aureole`). Fonts: Outfit (display), Inter (body). Honor `prefers-reduced-motion`, and every control gets a visible focus ring.

## Review Focus

1. **The client aborts mid-stream** (Stop button, closed tab). Rust must drop the upstream request so VieNeu frees its slot. Pinned by `abort_drops_upstream` in Task 1.
2. **PCM chunks split on an odd byte.** The player must carry the leftover byte into the next chunk, or the audio turns to static. Pinned by `PcmFrames` tests in Task 4.
3. **Play is pressed while VieNeu is still loading** (5 to 40 s after boot). The API returns 503 with `"proxy":"starting"`, and the UI shows "Đang khởi động giọng…", not a generic error. Pinned by `unreachable_upstream_is_503_with_phase` in Task 1, and handled in Task 4.
4. **All 4 streams plus the 4-slot queue are full.** The 429 and its `Retry-After` pass through, and the UI counts down. Pinned by `speech_passes_429_and_retry_after` in Task 1, and handled in Task 4.
5. **Vietnamese text with diacritics or emoji, or a 20 000-character body.** The bytes are forwarded unchanged (`speech_forwards_body_bytes_exactly` in Task 1), and a body over 64 KB gets 413 (`oversized_body_is_413` in Task 1).

---

### Task 1: Rust proxy router

**Files:**
- Create: `server/Cargo.toml`, `server/src/lib.rs`, `server/src/phase.rs`, `server/src/proxy.rs`
- Test: `server/tests/proxy.rs`

**Interfaces:**
- Produces:
  - `phase::Phase { Starting, Ready, Down }` with `fn label(self) -> &'static str` returning `"starting"|"ready"|"down"`.
  - `phase::PhaseCell` wrapping `AtomicU8`, with `new(Phase)`, `get() -> Phase`, `set(Phase)`. Shared as `Arc<PhaseCell>`.
  - `proxy::AppState { client: reqwest::Client, upstream: String /* no trailing slash */, phase: Arc<PhaseCell> }` (Clone).
  - `proxy::router(state: AppState) -> axum::Router`, holding the 4 allowed routes. Route-level method fallbacks return 404, and the body limit is applied here.

- [ ] **Step 1: `cargo init --lib server`, then add deps** (`axum`, `tokio` full, `reqwest` with `stream` and no default TLS needed, `futures-util`, `serde_json`, `tower-http` with `fs`). Build `reqwest::Client` with `connect_timeout(2s)` and no overall timeout, since streams are long.

- [ ] **Step 2: Write the failing tests in `server/tests/proxy.rs`.** A helper `spawn(router) -> SocketAddr` serves on `127.0.0.1:0`. The fake upstream is an axum router whose handlers record what they received.

```rust
#[tokio::test] async fn post_voices_is_404()                     // POST /v1/voices -> 404; also PUT /v1/audio/speech -> 404, GET /v1/anything -> 404
#[tokio::test] async fn speech_forwards_body_bytes_exactly()     // body = r#"{"input":"Xin chào 🦜 ạ","voice":"Ngọc Huyền"}"#; fake echoes body -> proxy response bytes == sent bytes; content-type application/json forwarded upstream
#[tokio::test] async fn speech_streams_and_keeps_headers()       // fake returns 200, content-type audio/pcm, x-request-id spk-1, x-sample-rate 48000, x-vieneu-ignored speed, body in 3 chunks -> all 4 headers + full body reach client
#[tokio::test] async fn speech_passes_429_and_retry_after()      // fake returns 429 + retry-after: 7 + JSON -> client sees 429, retry-after "7", same JSON
#[tokio::test] async fn voices_and_models_pass_through()         // GET both -> fake JSON verbatim
#[tokio::test] async fn health_adds_proxy_ready()                // fake /health {"status":"ok","active":1} -> 200 JSON with "active":1 and "proxy":"ready"
#[tokio::test] async fn unreachable_upstream_is_503_with_phase() // upstream = closed port, phase Starting -> POST speech and GET /health both 503, json["proxy"]=="starting"
#[tokio::test] async fn oversized_body_is_413()                  // 65537-byte body -> 413, upstream never called
#[tokio::test] async fn abort_drops_upstream()                   // fake speech streams forever (Body::from_stream of an endless interval) with a Drop guard that flips an AtomicBool; client reads 1 chunk then drops -> flag true within 1 s
```

- [ ] **Step 3: Run `cargo test --manifest-path server/Cargo.toml`.** Expected: compile failure, because `proxy::router` is not defined.

- [ ] **Step 4: Implement `phase.rs` and `proxy::router`.**
  - Forward the speech body with `Bytes` plus `DefaultBodyLimit::max(65536)`.
  - Stream the response with `Body::from_stream(resp.bytes_stream())`. Dropping the axum body drops the reqwest response, which closes the upstream connection; that closed connection is what Review Focus 1 relies on.
  - `/health` merges `"proxy": phase.label()` into the upstream JSON. When the upstream is up it sets phase-independent `"ready"`; when it is unreachable it returns 503 with the cell's label.
  - The 404 comes from each route's method fallback plus a `/v1/{*rest}` catch-all.

- [ ] **Step 5: Run the tests.** Expected: all 9 PASS.

- [ ] **Step 6: Commit** `feat(server): allow-listed streaming proxy to VieNeu`.

### Task 2: Supervisor, main and run script

**Files:**
- Create: `server/src/supervisor.rs`, `server/src/main.rs`, `run.sh`
- Modify: `server/src/lib.rs` (add `pub mod supervisor;`)
- Test: `server/tests/supervisor.rs`

**Interfaces:**
- Consumes: `PhaseCell`, `Phase`, `proxy::router`, `AppState` from Task 1.
- Produces:
  - `supervisor::backoff(attempt: u32) -> Duration`: 1 s × 2^attempt, capped at 30 s.
  - `supervisor::command(cmd: &Path) -> tokio::process::Command`: removes `PORT` and `HOST` from the environment and sets `kill_on_drop(true)`.
  - `supervisor::run(cmd: PathBuf, upstream: String, client: reqwest::Client, phase: Arc<PhaseCell>)` (async, never returns).

- [ ] **Step 1: Write the failing tests.**

```rust
#[test] fn backoff_doubles_then_caps() { assert_eq!(backoff(0), 1s); assert_eq!(backoff(1), 2s); assert_eq!(backoff(4), 16s); assert_eq!(backoff(5), 30s); assert_eq!(backoff(40), 30s); }
#[tokio::test] async fn command_strips_port_and_host() { // script file: #!/bin/sh\necho "${PORT-unset}|${HOST-unset}"; run with PORT=8020 HOST=0.0.0.0 set in the test process env
    assert_eq!(stdout.trim(), "unset|unset"); }
```

- [ ] **Step 2: Run `cargo test --manifest-path server/Cargo.toml --test supervisor`.** Expected: FAIL, because the items are undefined.

- [ ] **Step 3: Implement `backoff`, `command` and `run`.** `run` loops through these states:
  - **Existing VieNeu:** if `GET {upstream}/health` returns 200, set `Ready` and re-check every 5 s; when it stops answering, fall through to spawning. A VieNeu that was already running is never killed.
  - **No VieNeu:** spawn `command(cmd)` and set `Starting`. Poll `/health` every 1 s until it returns 200, then set `Ready` and reset `attempt`.
  - **Child exits:** set `Down`, log the exit status, sleep `backoff(attempt)`, then `attempt += 1`.
  - Use `tracing`, or `eprintln!` if keeping deps minimal (builder's call).

- [ ] **Step 4: Implement `main.rs`.**
  - Read the env defaults from Global Constraints. Expand `$HOME` in the default `VIENEU_CMD`.
  - Spawn `supervisor::run` as a task.
  - `Router = proxy::router(state).fallback_service(ServeDir::new(web_dir))`, bound to `0.0.0.0:PORT`.
  - `with_graceful_shutdown` on ctrl-c or SIGTERM. When the runtime ends the task drops the `Child`, and `kill_on_drop` kills Python.

- [ ] **Step 5: Write `run.sh`.** `set -e`; if `web/dist/index.html` is missing, run `(cd web && npm ci && npm run build)`; then `exec cargo run --release --manifest-path server/Cargo.toml`. Must be executable.

- [ ] **Step 6: Run `cargo test --manifest-path server/Cargo.toml`.** Expected: all tests PASS.

- [ ] **Step 7: Real smoke test.**
  - With `mkdir -p web/dist && echo ok > web/dist/index.html` as a placeholder, run `cargo run --release --manifest-path server/Cargo.toml &`.
  - Poll `curl -s localhost:8020/health` until `"proxy":"ready"` with `"max_streams":4`.
  - `curl -s localhost:8020/` gives `ok`.
  - `curl -s -o /dev/null -w '%{http_code}' -X POST localhost:8020/v1/voices` gives `404`.
  - Ctrl-C the server, then `lsof -nP -iTCP:8010 -sTCP:LISTEN` shows nothing: Python died with it.
  - Remove the placeholder.

- [ ] **Step 8: Commit** `feat(server): supervise VieNeu, serve web, run.sh`.

### Task 3: Astro shell, Aureole tokens, header with capacity dots

**Files:**
- Create: `web/` (via `npm create astro@latest web -- --template minimal --typescript strict --no-install --no-git --skip-houston`), `web/src/styles/tokens.css`, `web/src/styles/global.css`, `web/src/layouts/Base.astro`, `web/src/components/Header.astro`, `web/src/scripts/capacity.ts`, `web/src/scripts/voices.ts`, `web/src/config.ts`, `web/src/pages/index.astro`
- Test: `web/src/scripts/voices.test.ts`, `web/src/scripts/capacity.test.ts`

**Interfaces:**
- Produces:
  - `config.ts`: `export const API_BASE = "http://10.10.0.27:8020"` (docs only; the page itself calls relative URLs).
  - `voices.ts`: `export type Voice = { id: string; name: string; gender: string; region: "Bắc" | "Trung" | "Nam" | "Khác"; style: string; featured: boolean }`, `export function parseVoice(raw: { id: string; name: string; description: string; featured?: boolean | null }): Voice`, `export async function loadVoices(): Promise<Voice[]>` (GET `/v1/voices`, featured first, then `localeCompare(…, "vi")`).
  - `capacity.ts`: `export function dots(active: number, max = 4): boolean[]` (true = busy slot; the waiting count is rendered as its own label "N chờ"), plus `export function startCapacity(el: HTMLElement): void` (polls `/health` every 2 s while `document.visibilityState === "visible"`).
  - CSS custom properties named `--color-<token>`, `--space-<n>`, `--radius-<name>`, `--font-<name>`, `--shadow-<name>`, `--gradient-<name>`, `--dur-<name>`, `--ease-out`, `--ease-spring`, taken one-to-one from `_tokens.scss`.

- [ ] **Step 1: Write the failing tests** (`node --test`).

```ts
test("parseVoice splits description", () => deepEqual(parseVoice({id:"Ngọc Huyền",name:"Ngọc Huyền",description:"Nữ · Bắc · Giọng đọc tự nhiên",featured:true}), {id:"Ngọc Huyền",name:"Ngọc Huyền",gender:"Nữ",region:"Bắc",style:"Giọng đọc tự nhiên",featured:true}))
test("gender Nam and region Nam are distinct", () => { const v = parseVoice({id:"Thái Sơn",name:"Thái Sơn",description:"Nam · Nam · Phong cách kể chuyện"}); equal(v.gender,"Nam"); equal(v.region,"Nam"); equal(v.featured,false) })
test("unparseable description falls back", () => { const v = parseVoice({id:"x",name:"x",description:"giọng lạ"}); equal(v.region,"Khác"); equal(v.style,"giọng lạ") })
test("dots fill active then empty", () => deepEqual(dots(3), [true,true,true,false]))
test("dots clamp above max", () => deepEqual(dots(9), [true,true,true,true]))
```

- [ ] **Step 2: Add `"test": "node --test 'src/**/*.test.ts'"` to `web/package.json`, then run `npm test`.** Expected: FAIL (module not found).

- [ ] **Step 3: Implement the modules, the tokens and the shell.**
  - `tokens.css`: transcribe the SCSS maps into `:root` custom properties.
  - `global.css`: dark body `--color-bg`, Inter body text, Outfit headings, focus ring `0 0 0 2px var(--color-accent)`, and a `prefers-reduced-motion` block that zeroes durations.
  - `Base.astro`: imports the fonts and CSS, `<html lang="vi">`.
  - `Header.astro`: Aureole-style top bar with a ring logo mark + "AUREOLE · VOICE" in tracked caps, anchor nav (Thử giọng / API / Giọng) with the active underline as `--gradient-accent`, and on the right 4 dots + "N chờ" driven by `startCapacity`.
  - Add a dev proxy in `astro.config.mjs` (`vite.server.proxy` for `/v1` and `/health` → `http://127.0.0.1:8020`).

- [ ] **Step 4: Run `npm test && npx astro check && npm run build`.** Expected: tests pass, 0 check errors, and `dist/index.html` exists.

- [ ] **Step 5: Commit** `feat(web): Aureole tokens, shell, capacity indicator`.

### Task 4: Voice lab (streaming player)

**Files:**
- Create: `web/src/scripts/pcm.ts`, `web/src/scripts/player.ts`, `web/src/scripts/lab.ts`, `web/src/components/VoiceLab.astro`
- Modify: `web/src/pages/index.astro` (mount VoiceLab as the hero)
- Test: `web/src/scripts/pcm.test.ts`

**Interfaces:**
- Consumes: `loadVoices`, `Voice` (Task 3).
- Produces:
  - `pcm.ts`: `export class PcmFrames { push(bytes: Uint8Array): Int16Array }` (little-endian; keeps an odd trailing byte for the next push), `export function toFloat32(frames: Int16Array): Float32Array` (÷32768), `export function encodeWav(frames: Int16Array[], sampleRate: number): Blob` (44-byte RIFF header, PCM fmt 1, mono, 16-bit).
  - `player.ts`: `export class SpeechError extends Error { status: number; retryAfter?: number; phase?: string }`, and `export async function speak(o: { text: string; voice: string; signal: AbortSignal; ctx: AudioContext; out: AudioNode }): Promise<{ ttfa: number; wall: number; audioSeconds: number; frames: Int16Array[] }>`. It POSTs `/v1/audio/speech` with `{input, voice, response_format: "pcm"}`, plays each chunk as it arrives by scheduling `AudioBufferSourceNode`s at `max(ctx.currentTime + 0.05, nextStart)`, and throws `SpeechError` on a non-2xx response (parse `retry-after` and the JSON `proxy`).

- [ ] **Step 1: Write the failing tests.**

```ts
test("odd split carries the byte", () => { const p = new PcmFrames(); deepEqual([...p.push(new Uint8Array([1,0,2]))], [1]); deepEqual([...p.push(new Uint8Array([0,0xff,0xff]))], [2,-1]) })
test("toFloat32 scales", () => deepEqual([...toFloat32(new Int16Array([0,-32768,16384]))], [0,-1,0.5]))
test("encodeWav header", async () => { const b = new Uint8Array(await encodeWav([new Int16Array([1,2]),new Int16Array([3])], 48000).arrayBuffer());
  equal(b.length, 44+6); equal(ascii(b,0,4),"RIFF"); equal(ascii(b,8,12),"WAVE"); equal(u32(b,24),48000); equal(u16(b,22),1); equal(u16(b,34),16); equal(u32(b,40),6) })
```

- [ ] **Step 2: Run `npm test`.** Expected: FAIL.

- [ ] **Step 3: Implement `pcm.ts`, then `player.ts`.**

- [ ] **Step 4: Build `VoiceLab.astro` and `lab.ts` as a hero laid out like the spec sketch.**
  - Eyebrow "VOICE LAB" (cyan, tracked caps), title "Giọng Việt, ngay trên máy bạn", gradient underline.
  - Textarea with a `n/2000` counter (`maxlength=2000`).
  - 3 sample-sentence chips.
  - Voice picker grouped by region tabs (Bắc/Trung/Nam), ⭐ featured first, default `Ngọc Huyền`.
  - Buttons Đọc (accent fill + glow), Dừng, Tải WAV (enabled after a run).
  - Waveform canvas fed by an `AnalyserNode`, stroked with the violet→cyan gradient.
  - Metrics line "Tiếng đầu 0.21 s · RTF 0.23 · 7.0 s âm thanh".
  - Create or `resume()` the `AudioContext` inside the click handler (autoplay policy).
  - Dừng aborts the controller and stops scheduled sources.
  - Error copy:
    - 429: "Đang bận 4/4 luồng, thử lại sau N giây", counting down from `retryAfter`.
    - 503 with phase `starting`: "Đang khởi động giọng…".
    - 503 otherwise: "Engine giọng đang tắt, server sẽ tự bật lại".
    - 400: the server's `detail`.

- [ ] **Step 5: Run `npm test && npx astro check && npm run build`.** Expected: all pass.

- [ ] **Step 6: Commit** `feat(web): streaming voice lab`.

### Task 5: API docs and voice list

**Files:**
- Create: `web/src/components/ApiDocs.astro`, `web/src/components/VoiceList.astro`, `web/src/scripts/docs.ts`
- Modify: `web/src/pages/index.astro`

**Interfaces:**
- Consumes: `API_BASE` (Task 3), `loadVoices` (Task 3), `speak` (Task 4).

- [ ] **Step 1: Write `ApiDocs.astro` (`id="api"`).** Contents:
  - **Endpoint cards** for the 4 routes.
  - **Params table:** `input` (required, ≤ 20 000 chars), `voice` (default Ngọc Huyền, see list), `response_format` `wav|pcm`, `stream_format` `audio|sse`, `sample_rate` (48000 default), `temperature` 0.8, `top_k` 25, `top_p` 0.95, `repetition_penalty` 1.2, `max_chars` 256. Note that `speed`/`instructions` are ignored and reported in `X-VieNeu-Ignored`.
  - **Tabbed examples** via Astro `<Code>` with a dark theme, each with a Copy button (`docs.ts`, `navigator.clipboard`, "Đã copy" toast):
    - `curl … -o out.wav`;
    - JS `new OpenAI({ baseURL: API_BASE + "/v1", apiKey: "none" }).audio.speech.create({ model: "vieneu-tts-v3-turbo", voice: "Ngọc Huyền", input })`;
    - Python `OpenAI(base_url=…, api_key="none").audio.speech.create(...).write_to_file("out.wav")`;
    - streaming `fetch` reading PCM.
  - **Model id:** confirm the exact value from `GET /v1/models` before writing it.
  - **Errors table:** 400, 404, 413, 429 + `Retry-After`, 503 + `proxy`.
  - **Limits box:** 4 streams, queue of 4, 10 s wait, CPU M2 Pro, RTF 0.23 at 1 stream, 0.91 worst at 4.

- [ ] **Step 2: Write `VoiceList.astro` (`id="voices"`).** A card grid filled client-side from `loadVoices()`: name, ⭐, gender · region chip, style. A ▶ button speaks "Xin chào, mình là {name}." via `speak`, and only one sample plays at a time.

- [ ] **Step 3: Run `npm test && npx astro check && npm run build`.** Expected: all pass.

- [ ] **Step 4: Commit** `feat(web): API docs and voice list`.

### Task 6: End-to-end verification

**Files:** none new (fix whatever breaks in the owning file).

- [ ] **Step 1:** `./run.sh` (fresh build), then wait for `curl -s localhost:8020/health` to report `"proxy":"ready"`.
- [ ] **Step 2: Real audio through the proxy.** `curl -s -X POST localhost:8020/v1/audio/speech -H 'content-type: application/json' -d '{"input":"Xin chào Aureole","voice":"Ngọc Huyền"}' -o /tmp/x.wav && afinfo /tmp/x.wav` shows 48000 Hz, 1 ch, 16-bit, duration > 0.
- [ ] **Step 3: Concurrency.** Fire 9 simultaneous speech requests with a longer text, like `xargs -P 9`. Expected: 8 return 200 (4 run while 4 wait ≤ 10 s) and ≥ 1 returns 429 with `retry-after`. If timing makes the 9th succeed, raise the count until a 429 appears and note the result.
- [ ] **Step 4: OpenAI SDK from Python.** Use a throwaway venv, `pip install openai`, and call `.audio.speech.create(...)` against `http://10.10.0.27:8020/v1`. Expected: a non-empty wav.
- [ ] **Step 5: Visual check.** Headless Chrome screenshots of `http://localhost:8020` at 1440×900 and 390×844. Compare them by eye with the Aureole screenshots: dark bg, violet glow button, cyan eyebrow, gradient underline, no layout breaks on phone.
- [ ] **Step 6: Abort check.** Start a long speech request with curl, kill curl after 1 s, then within 2 s `/health` shows `"active":0`.
- [ ] **Step 7: Commit** any fixes: `fix: e2e findings`.
