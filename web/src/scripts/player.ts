import { PcmFrames, toFloat32 } from "./pcm.ts";

export const SAMPLE_RATE = 48000;

export class SpeechError extends Error {
  status: number;
  retryAfter?: number;
  phase?: string;

  constructor(message: string, status: number, retryAfter?: number, phase?: string) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
    this.phase = phase;
  }
}

export type SpeakResult = { ttfa: number; wall: number; audioSeconds: number; frames: Int16Array[] };

type SpeakOptions = {
  text: string;
  voice: string;
  signal: AbortSignal;
  ctx: AudioContext;
  out: AudioNode;
  /** Every scheduled source, so the caller can stop playback early. */
  onSource?: (src: AudioBufferSourceNode) => void;
};

async function toError(res: Response): Promise<SpeechError> {
  let body: { detail?: unknown; error?: unknown; proxy?: unknown } = {};
  try {
    body = await res.json();
  } catch {
    /* non-JSON error body */
  }
  const msg = typeof body.detail === "string" ? body.detail : typeof body.error === "string" ? body.error : `HTTP ${res.status}`;
  const ra = Number(res.headers.get("retry-after"));
  return new SpeechError(msg, res.status, ra > 0 ? ra : undefined, typeof body.proxy === "string" ? body.proxy : undefined);
}

/** POST /v1/audio/speech as PCM and play each chunk the moment it arrives. */
export async function speak(o: SpeakOptions): Promise<SpeakResult> {
  const t0 = performance.now();
  const res = await fetch("/v1/audio/speech", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ input: o.text, voice: o.voice, response_format: "pcm" }),
    signal: o.signal,
  });
  if (!res.ok || !res.body) throw await toError(res);

  const reader = res.body.getReader();
  const pcm = new PcmFrames();
  const frames: Int16Array[] = [];
  let ttfa = 0;
  let samples = 0;
  let next = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const f = pcm.push(value);
    if (f.length === 0) continue;
    if (!ttfa) ttfa = (performance.now() - t0) / 1000;
    frames.push(f);
    samples += f.length;

    const buf = o.ctx.createBuffer(1, f.length, SAMPLE_RATE);
    buf.getChannelData(0).set(toFloat32(f));
    const src = o.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(o.out);
    // A small lead keeps chunks gapless; generation runs ~4x faster than playback.
    next = Math.max(o.ctx.currentTime + 0.05, next);
    src.start(next);
    next += buf.duration;
    o.onSource?.(src);
  }
  return { ttfa, wall: (performance.now() - t0) / 1000, audioSeconds: samples / SAMPLE_RATE, frames };
}

/** Playback is over only when the stream has closed AND every scheduled chunk has ended.
 *  A chunk can end before the next one arrives (engine busy), which is not the end. */
export class PlaybackEnd {
  private live = 0;
  private done = false;
  private fired = false;
  private onEnd: () => void;

  constructor(onEnd: () => void) {
    this.onEnd = onEnd;
  }

  add(src: { onended: unknown }): void {
    this.live++;
    src.onended = () => {
      this.live--;
      this.check();
    };
  }

  finish(): void {
    this.done = true;
    this.check();
  }

  private check() {
    if (this.done && this.live === 0 && !this.fired) {
      this.fired = true;
      this.onEnd();
    }
  }
}
