// What the program remembers between runs: small JSON files in its data folder. Each is read once
// at the start and written a moment after a change.
import { api } from "./backend.ts";
import { toast } from "./ui.ts";

const all: (() => Promise<void>)[] = [];
/** Writes everything that still waits for its moment. */
export const flushAll = () => Promise.all(all.map((f) => f()));

export function stored(name: string, delay: number, value: () => unknown) {
  let timer = 0;
  /** The file is there but could not be read: writing would lose what is in it. */
  let locked = false;
  const flush = async () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = 0;
    if (!locked) await api.saveState(name, JSON.stringify(value())).catch(console.error);
  };
  all.push(flush);
  return {
    /** Writes within `delay` ms, however often it is called. */
    save: () => void (timer ||= setTimeout(flush, delay) as unknown as number),
    async load(use: (v: unknown) => void) {
      let raw: string | null = null;
      try {
        raw = await api.loadState(name);
        if (raw !== null) use(JSON.parse(raw));
      } catch (e) {
        console.error(name, e);
        // Damaged: the next change writes a new file, and this one is kept beside it for repair.
        if (raw !== null) return void (await api.saveState(`${name}-damaged-${Date.now()}`, raw).catch(console.error));
        locked = true;
        toast(`The file ${name}.json could not be read, so changes to it are not saved. Start the program again`, undefined, 9000);
      }
    },
  };
}
/** For files that hold a list: anything else counts as damaged. */
export function listOf<T>(v: unknown, ok: (x: T) => boolean): T[] {
  if (!Array.isArray(v)) throw new Error("not a list");
  return v.filter(ok);
}
