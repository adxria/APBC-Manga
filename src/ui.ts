// Tiny DOM helpers shared by all screens.
type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false || v === null) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v as EventListener);
    else if (k === "class") e.className = v as string;
    else if (k in e && k !== "list" && k !== "form") (e as unknown as Props)[k] = v;
    else e.setAttribute(k, v === true ? "" : String(v));
  }
  e.append(...kids.filter((x): x is Node | string => x !== null && x !== undefined && x !== false));
  return e;
}

const ICONS: Record<string, string> = {
  back: "M10 3 5 8l5 5",
  single: "M4 2.5h8v11H4z",
  double: "M1.5 3H8v10H1.5zM8 3h6.5v10H8z",
  auto: "M2 3h5v10H2zM9.5 3h4.500v10H9.500M9.500 3v2m0 2v2m0 2v2",
  strip: "M5 1v14M11 1v14M5 5.500h6M5 10.500h6",
  rtl: "M14 8H2m4-4L2 8l4 4",
  ltr: "M2 8h12m-4-4 4 4-4 4",
  select: "M2 5V2h3M11 2h3v3M14 11v3h-3M5 14H2v-3M5.500 8h5M8 5.500v5",
  settings: "M2 4.500h7M12.500 4.500H14M2 11.500h1.500M7 11.500h7M9 2.800v3.400M12.500 4.500a1.750 1.750 0 1 1-3.500 0 1.750 1.750 0 0 1 3.500 0M7 11.500a1.750 1.750 0 1 1-3.500 0 1.750 1.750 0 0 1 3.500 0",
  full: "M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4",
  sidebar: "M1.500 3h13v10h-13zM6 3v10",
  popout: "M9 2.500h4.500V7M13.500 2.500 8 8M6.500 3.500h-4v10h10v-4",
  close: "M3.500 3.500l9 9M12.500 3.500l-9 9",
  file: "M3.500 1.500h6l3 3v10h-9zM9.500 1.500v3h3",
  folder: "M1.500 3.500h4.500l1.500 2h7v7.500h-13z",
  prev: "M10 3 5 8l5 5",
  next: "M6 3l5 5-5 5",
  more: "M3.500 8h.01M8 8h.01M12.500 8h.01",
  search: "M7 12.500a5.500 5.500 0 1 0 0-11 5.500 5.500 0 0 0 0 11ZM11 11l3.500 3.500",
  check: "M3 8.500 6.500 12 13 4.500",
  plus: "M8 3v10M3 8h10",
  play: "M5 3v10l8-5z",
};
export function icon(name: keyof typeof ICONS | string) {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 16 16");
  s.setAttribute("class", "icon");
  s.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(s.namespaceURI!, "path") as SVGPathElement;
  p.setAttribute("d", ICONS[name] ?? "");
  s.append(p);
  return s;
}

export function iconButton(name: string, label: string, onclick: () => void, extra: Props = {}) {
  return h("button", { class: "ib", title: label, "aria-label": label, onclick, ...extra }, icon(name));
}

let toastTimer = 0;
export function toast(text: string, action?: { label: string; run(): void }, ms = 3200) {
  document.querySelector(".toast")?.remove();
  clearTimeout(toastTimer);
  const t = h("div", { class: "toast", role: "status" }, h("span", {}, text),
    action && h("button", { class: "link", onclick: () => (t.remove(), action.run()) }, action.label));
  document.body.append(t);
  toastTimer = window.setTimeout(() => t.remove(), ms);
}

export const message = (e: unknown) => (typeof e === "string" ? e : ((e as Error)?.message ?? String(e)));

/** "1 item", "2 items" */
export function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}
