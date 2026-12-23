import { test } from "node:test";
import { deepEqual, equal } from "node:assert/strict";
import { parseVoice } from "./voices.ts";

test("parseVoice splits description", () =>
  deepEqual(
    parseVoice({ id: "Ngọc Huyền", name: "Ngọc Huyền", description: "Nữ · Bắc · Giọng đọc tự nhiên", featured: true }),
    { id: "Ngọc Huyền", name: "Ngọc Huyền", gender: "Nữ", region: "Bắc", style: "Giọng đọc tự nhiên", featured: true },
  ));

test("gender Nam and region Nam are distinct", () => {
  const v = parseVoice({ id: "Thái Sơn", name: "Thái Sơn", description: "Nam · Nam · Phong cách kể chuyện" });
  equal(v.gender, "Nam");
  equal(v.region, "Nam");
  equal(v.featured, false);
});

test("unparseable description falls back", () => {
  const v = parseVoice({ id: "x", name: "x", description: "giọng lạ" });
  equal(v.region, "Khác");
  equal(v.style, "giọng lạ");
});
