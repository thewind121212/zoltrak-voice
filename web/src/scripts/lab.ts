import { encodeWav } from "./pcm.ts";
import { SAMPLE_RATE, SpeechError, speak, type SpeakResult } from "./player.ts";
import { loadVoices, type Voice } from "./voices.ts";
import { MAX_STREAMS } from "./capacity.ts";

const DEFAULT_VOICE = "Ngọc Huyền";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = className;
  if (text) e.textContent = text;
  return e;
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
}

export function mountLab(root: HTMLElement): void {
  const q = <T extends Element>(s: string) => root.querySelector<T>(s)!;
  const text = q<HTMLTextAreaElement>("#lab-text");
  const count = q<HTMLElement>("[data-count]");
  const speakBtn = q<HTMLButtonElement>("[data-speak]");
  const stopBtn = q<HTMLButtonElement>("[data-stop]");
  const dl = q<HTMLAnchorElement>("[data-download]");
  const status = q<HTMLElement>("[data-status]");
  const list = q<HTMLElement>("[data-voice-list]");
  const canvas = q<HTMLCanvasElement>("[data-wave]");
  const star = document.querySelector<HTMLTemplateElement>("template[data-star]");
  const tabs = [...root.querySelectorAll<HTMLButtonElement>("[data-region]")];
  const css = getComputedStyle(document.documentElement);

  let voices: Voice[] = [];
  let voice = DEFAULT_VOICE;
  let region = "Bắc";
  let ctx: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let controller: AbortController | null = null;
  let sources: AudioBufferSourceNode[] = [];
  let dlUrl = "";
  let cooldown = 0;

  const say = (msg: string, tone: "" | "warn" | "error" = "") => {
    status.textContent = msg;
    status.dataset.tone = tone;
  };

  // ---------------------------------------------------------------- text
  const updateCount = () => (count.textContent = `${text.value.length}/2000`);
  text.addEventListener("input", updateCount);
  text.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) run();
  });
  updateCount();
  for (const b of root.querySelectorAll<HTMLButtonElement>("[data-sample]")) {
    b.addEventListener("click", () => {
      text.value = b.dataset.sample ?? "";
      updateCount();
      text.focus();
    });
  }

  // -------------------------------------------------------------- voices
  function renderVoices() {
    const shown = voices.filter((v) => v.region === region);
    if (shown.length === 0) {
      list.replaceChildren(el("p", "empty", "Chưa có giọng nào cho miền này."));
      return;
    }
    list.replaceChildren(
      ...shown.map((v) => {
        const b = el("button", "voice");
        b.type = "button";
        b.setAttribute("role", "radio");
        b.setAttribute("aria-checked", String(v.id === voice));
        const name = el("span", "vname", v.name);
        if (v.featured && star) name.append(star.content.cloneNode(true));
        b.append(el("span", "avatar", initials(v.name)), name, el("span", "vmeta", `${v.gender}, ${v.style.toLowerCase()}`));
        b.addEventListener("click", () => {
          voice = v.id;
          renderVoices();
        });
        return b;
      }),
    );
  }

  function selectRegion(r: string) {
    region = r;
    for (const t of tabs) t.setAttribute("aria-selected", String(t.dataset.region === r));
    renderVoices();
  }
  for (const t of tabs) t.addEventListener("click", () => selectRegion(t.dataset.region ?? "Bắc"));

  async function initVoices() {
    try {
      voices = await loadVoices();
      const d = voices.find((v) => v.id === DEFAULT_VOICE) ?? voices[0];
      if (d) voice = d.id;
      selectRegion(d && d.region !== "Khác" ? d.region : region);
    } catch {
      list.replaceChildren(el("p", "empty", "Engine giọng đang khởi động, tự thử lại sau 3 giây."));
      setTimeout(initVoices, 3000);
    }
  }
  initVoices();

  // ---------------------------------------------------------------- wave
  const g = canvas.getContext("2d")!;
  const accent = css.getPropertyValue("--color-accent").trim() || "#9565f8";
  const glow = css.getPropertyValue("--color-glow").trim() || "#55e6ff";
  let raf = 0;

  function stroke(data?: Uint8Array) {
    const { width: w, height: h } = canvas;
    const dpr = devicePixelRatio || 1;
    g.clearRect(0, 0, w, h);
    const grad = g.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, accent);
    grad.addColorStop(1, glow);
    g.lineWidth = 2 * dpr;
    g.strokeStyle = grad;
    g.shadowColor = accent;
    g.shadowBlur = 14 * dpr;
    g.beginPath();
    const n = data ? data.length : 2;
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * w;
      const dev = data ? ((data[i] - 128) / 128) * 1.8 : 0; // speech is quiet; boost for visibility
      const y = h / 2 + Math.max(-1, Math.min(1, dev)) * (h / 2 - 6 * dpr);
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
  }

  new ResizeObserver(() => {
    const r = canvas.getBoundingClientRect();
    canvas.width = Math.round(r.width * (devicePixelRatio || 1));
    canvas.height = Math.round(r.height * (devicePixelRatio || 1));
    if (!raf) stroke();
  }).observe(canvas);

  function startWave() {
    if (!analyser || raf) return;
    const data = new Uint8Array(analyser.fftSize);
    const loop = () => {
      analyser!.getByteTimeDomainData(data);
      stroke(data);
      raf = requestAnimationFrame(loop);
    };
    loop();
  }

  function stopWave() {
    cancelAnimationFrame(raf);
    raf = 0;
    stroke();
  }

  // ------------------------------------------------------------ playback
  function stopPlayback() {
    for (const s of sources) {
      s.onended = null;
      try {
        s.stop();
      } catch {
        /* not started yet */
      }
    }
    sources = [];
    stopBtn.disabled = true;
    stopWave();
  }

  function track(src: AudioBufferSourceNode) {
    const prev = sources.at(-1);
    if (prev) prev.onended = null;
    sources.push(src);
    // Only the newest chunk decides when playback is over.
    src.onended = () => {
      if (!controller) {
        sources = [];
        stopBtn.disabled = true;
        stopWave();
      }
    };
  }

  function showResult(r: SpeakResult) {
    q<HTMLElement>("[data-ttfa]").textContent = `${r.ttfa.toFixed(2)} s`;
    q<HTMLElement>("[data-rtf]").textContent = r.audioSeconds > 0 ? (r.wall / r.audioSeconds).toFixed(2) : "-";
    q<HTMLElement>("[data-dur]").textContent = `${r.audioSeconds.toFixed(1)} s`;
    if (dlUrl) URL.revokeObjectURL(dlUrl);
    dlUrl = URL.createObjectURL(encodeWav(r.frames, SAMPLE_RATE));
    dl.href = dlUrl;
    dl.download = `aureole-voice-${voice.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, "-").toLowerCase()}.wav`;
    dl.setAttribute("aria-disabled", "false");
    dl.removeAttribute("tabindex");
  }

  function startCooldown(seconds: number) {
    cooldown = seconds;
    speakBtn.disabled = true;
    const tick = () => {
      if (cooldown <= 0) {
        speakBtn.disabled = false;
        say("Đã có luồng trống, bấm Đọc lại nhé.");
        return;
      }
      say(`Đang bận ${MAX_STREAMS}/${MAX_STREAMS} luồng, thử lại sau ${cooldown} giây.`, "warn");
      cooldown -= 1;
      setTimeout(tick, 1000);
    };
    tick();
  }

  function explain(e: unknown) {
    if (!(e instanceof SpeechError)) return say("Mất kết nối tới server giọng.", "error");
    if (e.status === 429) return startCooldown(e.retryAfter ?? 5);
    if (e.status === 503 && e.phase === "starting") return say("Đang khởi động giọng, thử lại sau vài giây.", "warn");
    if (e.status === 503) return say("Engine giọng đang tắt, server sẽ tự bật lại.", "error");
    say(`Lỗi ${e.status}: ${e.message}`, "error");
  }

  async function run() {
    if (speakBtn.disabled) return;
    const t = text.value.trim();
    if (!t) {
      say("Gõ một câu trước đã.", "warn");
      text.focus();
      return;
    }
    stopPlayback();
    // Created and resumed inside the click: browsers block audio that starts on its own.
    ctx ??= new AudioContext();
    await ctx.resume();
    if (!analyser) {
      analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.connect(ctx.destination);
    }
    controller = new AbortController();
    speakBtn.disabled = true;
    stopBtn.disabled = false;
    say("Đang tạo giọng…");
    startWave();
    try {
      const r = await speak({ text: t, voice, signal: controller.signal, ctx, out: analyser, onSource: track });
      showResult(r);
      say(`Đã đọc bằng giọng ${voice}.`);
    } catch (e) {
      if (controller.signal.aborted) say("Đã dừng.");
      else explain(e);
      stopPlayback();
    } finally {
      controller = null;
      if (cooldown <= 0) speakBtn.disabled = false;
      if (sources.length === 0) stopPlayback();
    }
  }

  speakBtn.addEventListener("click", run);
  stopBtn.addEventListener("click", () => {
    controller?.abort();
    stopPlayback();
    say("Đã dừng.");
  });
}
