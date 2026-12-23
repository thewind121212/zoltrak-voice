import { test } from "node:test";
import { deepEqual } from "node:assert/strict";
import { dots } from "./capacity.ts";

test("dots fill active then empty", () => deepEqual(dots(3), [true, true, true, false]));
test("dots clamp above max", () => deepEqual(dots(9), [true, true, true, true]));
