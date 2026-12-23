import { test } from "node:test";
import { deepEqual, equal } from "node:assert/strict";
import { PcmFrames, encodeWav, toFloat32 } from "./pcm.ts";

const ascii = (b: Uint8Array, s: number, e: number) => String.fromCharCode(...b.slice(s, e));
const u16 = (b: Uint8Array, o: number) => new DataView(b.buffer).getUint16(o, true);
const u32 = (b: Uint8Array, o: number) => new DataView(b.buffer).getUint32(o, true);

test("odd split carries the byte", () => {
  const p = new PcmFrames();
  deepEqual([...p.push(new Uint8Array([1, 0, 2]))], [1]);
  deepEqual([...p.push(new Uint8Array([0, 0xff, 0xff]))], [2, -1]);
});

test("toFloat32 scales", () => deepEqual([...toFloat32(new Int16Array([0, -32768, 16384]))], [0, -1, 0.5]));

test("encodeWav header", async () => {
  const b = new Uint8Array(await encodeWav([new Int16Array([1, 2]), new Int16Array([3])], 48000).arrayBuffer());
  equal(b.length, 44 + 6);
  equal(ascii(b, 0, 4), "RIFF");
  equal(u32(b, 4), 36 + 6);
  equal(ascii(b, 8, 12), "WAVE");
  equal(u16(b, 20), 1); // PCM
  equal(u16(b, 22), 1); // mono
  equal(u32(b, 24), 48000);
  equal(u16(b, 34), 16);
  equal(ascii(b, 36, 40), "data");
  equal(u32(b, 40), 6);
  deepEqual([...new Int16Array(b.buffer.slice(44))], [1, 2, 3]);
});
