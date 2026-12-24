import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_KEYS, findAction, yieldKeys } from "../src/keys.ts";
import { boxAt, buildFrames, fitFrame, layoutStrip, looksLikeStrip, moveRect, sliceRegion } from "../src/layout.ts";
import { assemble, bubbleAt, sentenceCase, words } from "../src/ocrtext.ts";

const P = { w: 1000, h: 1500 }, WIDE = { w: 2000, h: 1500 };
const ids = (f: ReturnType<typeof buildFrames>) => f.map((x) => x.map((s) => s.page + (s.part ? "abc"[s.part - 1] : "")).join("+"));
const opts = { double: true, coverAlone: true, splitWide: false, alone: new Set<number>() };

test("spreads: cover alone, wide pages alone, pairing restarts after them", () => {
  assert.deepEqual(ids(buildFrames([P, P, P, P, WIDE, P, P, P], opts)), ["0", "1+2", "3", "4", "5+6", "7"]);
  assert.deepEqual(ids(buildFrames([P, P, P, P], { ...opts, coverAlone: false })), ["0+1", "2+3"]);
  assert.deepEqual(ids(buildFrames([P, P, P, P, P], { ...opts, alone: new Set([1]) })), ["0", "1", "2+3", "4"]);
});
test("wide pages can be cut in half for single-page reading", () => {
  assert.deepEqual(ids(buildFrames([P, WIDE, P], { ...opts, double: false, splitWide: true })), ["0", "1a", "1b", "2"]);
  assert.equal(sliceRegion(1, "rtl").x, 0.5);
  assert.equal(sliceRegion(1, "ltr").x, 0);
});
test("fitting: RTL puts the first page on the right, sizes are whole device pixels", () => {
  const dpr = 1.25;
  const r = fitFrame([P, P], { w: 1600, h: 900 }, "rtl", { fit: "page", zoom: 1, gap: 0, pad: 0, upscale: true, dpr });
  assert.ok(r.boxes[0].x > r.boxes[1].x);
  assert.equal(r.boxes[1].x + r.boxes[1].w, r.boxes[0].x);
  for (const b of r.boxes) for (const v of [b.x, b.y, b.w, b.h]) assert.ok(Math.abs(v * dpr - Math.round(v * dpr)) < 1e-6);
  assert.deepEqual(r.content, { w: 1600, h: 900 });
  const w = fitFrame([P], { w: 800, h: 600 }, "ltr", { fit: "width", zoom: 1, gap: 0, pad: 0, upscale: true, dpr: 1 });
  assert.deepEqual(w.content, { w: 800, h: 1200 });
  const small = fitFrame([{ w: 100, h: 150 }], { w: 800, h: 600 }, "ltr", { fit: "page", zoom: 1, gap: 0, pad: 0, upscale: false, dpr: 1 });
  assert.equal(small.boxes[0].h, 150);
});
test("strip", () => {
  const s = layoutStrip([P, { w: 0, h: 0 }, P], { w: 1000, h: 800 }, { percent: 50, maxPx: 0, gap: 10, upscale: true, dpr: 1 });
  assert.equal(s.height, 750 * 3 + 20);
  assert.equal(boxAt(s.boxes, 0), 0);
  assert.equal(boxAt(s.boxes, 755), 1);
  assert.equal(boxAt(s.boxes, 1e9), 2);
  assert.ok(looksLikeStrip([{ w: 800, h: 9000 }, { w: 800, h: 5000 }]) && !looksLikeStrip([P, P, WIDE]));
});
test("zoomed strip", () => {
  const z = layoutStrip([P, P], { w: 1000, h: 800 }, { percent: 50, maxPx: 0, gap: 0, upscale: true, dpr: 1, zoom: 3, margin: 500 });
  // 1500 px wide pages: the column is as wide as a page, with free space on both sides.
  assert.deepEqual(z.boxes[0], { x: 500, y: 0, w: 1500, h: 2250 });
  assert.equal(z.width, 2500);
  const n = layoutStrip([P, { w: 400, h: 600 }], { w: 1000, h: 800 }, { percent: 80, maxPx: 0, gap: 0, upscale: false, dpr: 1, zoom: 2, margin: 0 });
  // Narrower pages stay centred on the widest one.
  assert.equal(n.boxes[0].x + n.boxes[0].w / 2, n.boxes[1].x + n.boxes[1].w / 2);
});

const line = (text: string, cx: number, cy: number, w = 200, h = 30, angle = 0) => ({ text, cx, cy, w, h, angle, conf: 1 });
const T = { dir: "rtl" as const, fixCaps: true, joinLines: true };
test("lines of a bubble become one sentence in normal case", () => {
  assert.equal(assemble([line("ON THE ROOF", 100, 90), line("WHAT ARE", 100, 20), line("YOU DOING", 100, 55)], T), "What are you doing on the roof");
  assert.equal(assemble([line("I'LL STOP EVERY-", 100, 20), line("THING, KENJI-", 100, 55), line("KUN. 1'M SURE…", 100, 90)], T), "I'll stop everything, Kenji-kun. I'm sure...");
});
test("fragments of one line join, two bubbles follow manga order", () => {
  assert.equal(assemble([line("YOU!", 175, 20, 60), line("HEY", 120, 21, 60)], T), "Hey you!");
  // A name tag beside the bubble, with a gap as narrow as a space.
  assert.equal(assemble([line("YOU ARE HERE", 200, 20, 120), line("WITH US.", 200, 55, 90), line("KITA", 125, 55, 40)], T), "You are here with us.\nKita");
  const two = [line("SECOND BUBBLE", 100, 30), line("FIRST BUBBLE", 600, 25)];
  assert.equal(assemble(two, T), "First bubble\nSecond bubble");
  assert.equal(assemble(two, { ...T, dir: "ltr" }), "Second bubble\nFirst bubble");
});
test("tilted text keeps its line order", () => {
  const a = 0.25, rot = (t: string, x: number, y: number) => line(t, x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a), 200, 30, a);
  const f = [rot("THAT POWER...", 0, 0), rot("IT", 113, 2), rot("CAN'T BE", 10, 34), rot("HUMAN!", 5, 68)];
  f[1].w = 30;
  assert.equal(assemble(f, T), "That power... It can't be human!");
});
test("a click finds the bubble under it or right next to it", () => {
  const page = [line("GET OUT", 150, 40), line("OF HERE!", 150, 75), line("NO WAY.", 700, 60), line("KENJI", 150, 600)];
  const hit = bubbleAt(page, { x: 140, y: 60 }, T)!;
  assert.equal(hit.text, "Get out of here!");
  assert.deepEqual(hit.box, { x: 50, y: 25, w: 200, h: 65 });
  assert.equal(bubbleAt(page, { x: 700, y: 110 }, T)!.text, "No way.");
  assert.equal(bubbleAt(page, { x: 420, y: 330 }, T), null);
  assert.equal(bubbleAt([], { x: 0, y: 0 }, T), null);
});
test("a tilted bubble is found and its box covers it", () => {
  const a = 0.3, rot = (t: string, x: number, y: number) => line(t, 500 + x * Math.cos(a) - y * Math.sin(a), 500 + x * Math.sin(a) + y * Math.cos(a), 200, 30, a);
  const hit = bubbleAt([rot("RUN", 0, 0), rot("AWAY!", 0, 34)], { x: 495, y: 515 }, T)!;
  assert.equal(hit.text, "Run away!");
  assert.ok(hit.box.x < 420 && hit.box.x + hit.box.w > 580 && hit.box.y < 480 && hit.box.y + hit.box.h > 540);
});
test("a phrase is cut into words to look up", () => {
  const w = (t: string) => words(t).flatMap((p) => p.word ?? []);
  assert.deepEqual(w("Don't give up, Kenji-kun! It's OK."), ["don't", "give", "up", "Kenji-kun", "it's", "ok"]);
  assert.deepEqual(w("I'm here. \"Wait\"\nWhat?"), ["I'm", "here", "wait", "what"]);
  assert.equal(words("Hey... you!").map((p) => p.text).join(""), "Hey... you!");
});
test("normal case stays as it is", () => {
  assert.equal(sentenceCase("Is that Kenji?"), "Is that Kenji?");
  assert.equal(sentenceCase("WHAT?! I SAID NO, MR. SMITH."), "What?! I said no, Mr. Smith.");
});

test("moving a selection keeps its size and stays inside the reading area", () => {
  const bounds = { left: 100, top: 50, right: 900, bottom: 650 };
  const r = { x: 300, y: 200, w: 120, h: 80 };
  assert.deepEqual(moveRect(r, 40, -30, bounds), { x: 340, y: 170, w: 120, h: 80 });
  assert.deepEqual(moveRect(r, -500, -500, bounds), { x: 100, y: 50, w: 120, h: 80 });
  assert.deepEqual(moveRect(r, 5000, 5000, bounds), { x: 780, y: 570, w: 120, h: 80 });
  assert.deepEqual(moveRect({ x: 0, y: 0, w: 2000, h: 10 }, 30, 0, bounds), { x: 100, y: 50, w: 2000, h: 10 });
});
test("a new action does not take a key the user gave to an older one", () => {
  const { listen: _, ...old } = { ...DEFAULT_KEYS, fit: ["KeyL"] };
  const keys = yieldKeys({ ...DEFAULT_KEYS, fit: ["KeyL"] }, old);
  assert.equal(findAction(keys, "KeyL"), "fit");
  assert.deepEqual(keys.listen, []);
  assert.deepEqual(keys.next, DEFAULT_KEYS.next);
});
