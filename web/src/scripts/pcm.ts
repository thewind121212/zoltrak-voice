/** Turns a byte stream of s16le PCM into Int16 frames, carrying an odd trailing byte across chunks. */
export class PcmFrames {
  private carry: number | null = null;

  push(bytes: Uint8Array): Int16Array {
    let src = bytes;
    if (this.carry !== null) {
      src = new Uint8Array(bytes.length + 1);
      src[0] = this.carry;
      src.set(bytes, 1);
      this.carry = null;
    }
    const n = src.length >> 1;
    if (src.length & 1) this.carry = src[src.length - 1];
    const view = new DataView(src.buffer, src.byteOffset, n * 2);
    const out = new Int16Array(n);
    for (let i = 0; i < n; i++) out[i] = view.getInt16(i * 2, true);
    return out;
  }
}

export function toFloat32(frames: Int16Array): Float32Array {
  const out = new Float32Array(frames.length);
  for (let i = 0; i < frames.length; i++) out[i] = frames[i] / 32768;
  return out;
}

/** 16-bit mono PCM WAV. */
export function encodeWav(frames: Int16Array[], sampleRate: number): Blob {
  const samples = frames.reduce((n, f) => n + f.length, 0);
  const dataBytes = samples * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + dataBytes, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true); // byte rate
  v.setUint16(32, 2, true); // block align
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, dataBytes, true);
  let o = 44;
  for (const f of frames) for (const s of f) (v.setInt16(o, s, true), (o += 2));
  return new Blob([buf], { type: "audio/wav" });
}
