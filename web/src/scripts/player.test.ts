import { test } from "node:test";
import { equal } from "node:assert/strict";
import { PlaybackEnd } from "./player.ts";

type Src = { onended: unknown };
const src = (): Src => ({ onended: null });
const fire = (s: Src) => (s.onended as () => void)();

test("a chunk ending before the next arrives does not end playback", () => {
  let ends = 0;
  const end = new PlaybackEnd(() => ends++);
  const a = src();
  end.add(a);
  fire(a); // underrun: stream still open
  equal(ends, 0);
  const b = src();
  end.add(b);
  end.finish();
  equal(ends, 0);
  fire(b);
  equal(ends, 1);
});

test("stream closing after the last chunk ended ends playback once", () => {
  let ends = 0;
  const end = new PlaybackEnd(() => ends++);
  const a = src();
  end.add(a);
  fire(a);
  end.finish();
  end.finish();
  equal(ends, 1);
});

test("an empty stream ends at finish", () => {
  let ends = 0;
  new PlaybackEnd(() => ends++).finish();
  equal(ends, 1);
});
