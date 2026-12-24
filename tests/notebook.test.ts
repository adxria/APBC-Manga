import assert from "node:assert/strict";
import { test } from "node:test";
// The backend module looks at the window when it loads.
Object.assign(globalThis, { window: globalThis, location: new URL("http://localhost/") });
const { ankiText, schedule } = await import("../src/notebook.ts");

const DAY = 86_400_000;
test("reviews move further apart while a note is remembered", () => {
  let s = { step: 0, due: 0 };
  const days: number[] = [];
  for (let i = 0; i < 9; i++) {
    s = schedule(s.step, true, 0);
    days.push(s.due / DAY);
  }
  assert.deepEqual(days, [1, 3, 7, 14, 30, 90, 180, 180, 180]);
  assert.deepEqual(schedule(5, false, 1000), { step: 0, due: 1000 });
});
test("Anki does not take quotes and # in a phrase for its own marks", () => {
  const n = { id: "1", ts: 0, step: 0, due: 0, text: '"None shall leave!" he said', translation: "#1", context: undefined, from: undefined };
  assert.equal(ankiText([n]).split("\n")[3], "&quot;None shall leave!&quot; he said\t&#35;1\t");
});
test("Anki export keeps one note per line", () => {
  const n = { id: "1", ts: 0, step: 0, due: 0, text: "A\tB\n<C>", translation: "Д & Е", context: "phrase", from: { path: "p", title: "Ch 1", page: 4 } };
  const rows = ankiText([n, { ...n, context: undefined, from: undefined }]).slice(0, -1).split("\n");
  assert.equal(rows.length, 5);
  assert.equal(rows[3], "A B<br>&lt;C><br><i>phrase</i>\tД &amp; Е\tCh 1, page 5");
  assert.equal(rows[4], "A B<br>&lt;C>\tД &amp; Е\t");
});
