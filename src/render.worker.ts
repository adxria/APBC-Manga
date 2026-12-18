// Decodes page images and scales them to exactly the pixels needed on screen.
//
// Browsers shrink big scans with mipmaps, which blurs lines and makes moiré out of screentone.
// Here a two-pass Lanczos filter runs on the GPU instead (falls back to canvas 2D without WebGL2).

export interface TileJob {
  t: "tile"; id: number; prio: number; page: number;
  /** Region of the page (fractions) covered by the whole box, and the box size in device pixels. */
  fx: number; fy: number; fw: number; fh: number; W: number; H: number;
  /** The tile inside the box. */
  x: number; y: number; w: number; h: number;
  quality: "sharp" | "soft" | "pixel";
}
export interface CropPart { page: number; fx: number; fy: number; fw: number; fh: number; dx: number; dy: number; dw: number; dh: number }
export type ToWorker =
  | { t: "book"; base: string; id: number; external: boolean }
  | TileJob
  | { t: "cancel"; ids: number[] }
  | { t: "prefetch"; pages: number[] }
  | { t: "crop"; id: number; parts: CropPart[]; maxSide: number }
  | { t: "bitmap"; page: number; bitmap: ImageBitmap | null; error?: string };
export type FromWorker =
  | { t: "tile"; id: number; bitmap: ImageBitmap }
  | { t: "size"; page: number; w: number; h: number }
  | { t: "fail"; id: number; page: number; error: string }
  | { t: "crop"; id: number; w: number; h: number; data: Uint8Array }
  | { t: "need"; page: number };

const post = (m: FromWorker, tr: Transferable[] = []) => (self as unknown as Worker).postMessage(m, tr);

// ------------------------------------------------------------ decoded pages

const CACHE_PIXELS = 110e6; // about 440 MB of RGBA at most
interface Src { p: Promise<ImageBitmap>; bmp?: ImageBitmap; users: number; last: number }
let book = { base: "", id: 0, external: false };
const cache = new Map<number, Src>();
const waiting = new Map<number, { ok(b: ImageBitmap): void; no(e: unknown): void }>();
let clock = 0;

function source(page: number): Src {
  let s = cache.get(page);
  if (!s) {
    s = { p: load(page), users: 0, last: 0 };
    cache.set(page, s);
    const mine = s;
    s.p.then(
      (b) => {
        mine.bmp = b;
        post({ t: "size", page, w: b.width, h: b.height });
        evict();
      },
      () => cache.get(page) === mine && cache.delete(page),
    );
  }
  s.last = ++clock;
  return s;
}

async function load(page: number): Promise<ImageBitmap> {
  const { base, id, external } = book;
  const ask = () =>
    new Promise<ImageBitmap>((ok, no) => {
      waiting.set(page, { ok, no });
      post({ t: "need", page });
    });
  if (external) return ask();
  const r = await fetch(`${base}${id}/${page}`).catch(() => null);
  if (!r) return ask(); // This WebView does not let workers load pages: the window will do it.
  if (!r.ok) throw new Error((await r.text()) || `HTTP ${r.status}`);
  return createImageBitmap(await r.blob()).catch(() => {
    throw new Error("the image file is damaged");
  });
}

function evict() {
  let total = 0;
  const idle: [number, Src][] = [];
  for (const [k, s] of cache) {
    if (!s.bmp) continue;
    total += s.bmp.width * s.bmp.height;
    if (!s.users) idle.push([k, s]);
  }
  idle.sort((a, b) => a[1].last - b[1].last);
  while (total > CACHE_PIXELS && idle.length > 1) {
    const [k, s] = idle.shift()!;
    total -= s.bmp!.width * s.bmp!.height;
    drop(k, s);
  }
}
function drop(k: number, s: Src) {
  cache.delete(k);
  gl?.forget(s.bmp);
  s.bmp?.close();
}

async function using<T>(page: number, f: (b: ImageBitmap) => T | Promise<T>): Promise<T> {
  const s = source(page);
  s.users++;
  try {
    return await f(await s.p);
  } finally {
    s.users--;
    // The book may have been closed meanwhile.
    if (!s.users && cache.get(page) !== s) {
      gl?.forget(s.bmp);
      s.bmp?.close();
    }
  }
}

// ------------------------------------------------------------ queue

const queue: TileJob[] = [];
let active = 0;

function pump() {
  while (active < 4 && queue.length) {
    let best = 0;
    for (let i = 1; i < queue.length; i++) if (queue[i].prio < queue[best].prio) best = i;
    const j = queue.splice(best, 1)[0];
    active++;
    using(j.page, (b) => draw(b, j))
      .then((bitmap) => post({ t: "tile", id: j.id, bitmap }, [bitmap]))
      .catch((e) => post({ t: "fail", id: j.id, page: j.page, error: String(e?.message ?? e) }))
      .finally(() => {
        active--;
        pump();
      });
  }
}

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if (m.t === "book") {
    book = m;
    queue.length = 0;
    // Pages the window was asked to draw for the old book will never come: a job waiting for one
    // would keep its slot of the queue for good, and four of them stop all drawing.
    for (const w of waiting.values()) w.no(new Error("the book was closed"));
    waiting.clear();
    for (const [k, s] of [...cache]) s.users ? cache.delete(k) : drop(k, s);
  } else if (m.t === "tile") {
    queue.push(m);
    pump();
  } else if (m.t === "cancel") {
    const ids = new Set(m.ids);
    for (let i = queue.length - 1; i >= 0; i--) if (ids.has(queue[i].id)) queue.splice(i, 1);
  } else if (m.t === "prefetch") {
    m.pages.forEach((p) => source(p).p.catch(() => {}));
  } else if (m.t === "crop") {
    void crop(m.id, m.parts, m.maxSide);
  } else if (m.t === "bitmap") {
    const w = waiting.get(m.page);
    waiting.delete(m.page);
    if (m.bitmap) w ? w.ok(m.bitmap) : m.bitmap.close();
    else w?.no(new Error(m.error ?? "the page was not drawn"));
  }
};

/** Original pixels under the selection, for OCR. */
async function crop(id: number, parts: CropPart[], maxSide: number) {
  try {
    let scale = 0;
    for (const p of parts) await using(p.page, (b) => void (scale = Math.max(scale, (p.fw * b.width) / p.dw)));
    const W = Math.max(...parts.map((p) => p.dx + p.dw)), H = Math.max(...parts.map((p) => p.dy + p.dh));
    scale = Math.min(scale, maxSide / Math.max(W, H));
    const c = new OffscreenCanvas(Math.max(1, Math.round(W * scale)), Math.max(1, Math.round(H * scale)));
    const x = c.getContext("2d", { willReadFrequently: true })!;
    x.fillStyle = "#fff";
    x.fillRect(0, 0, c.width, c.height);
    x.imageSmoothingQuality = "high";
    for (const p of parts)
      await using(p.page, (b) =>
        x.drawImage(b, p.fx * b.width, p.fy * b.height, p.fw * b.width, p.fh * b.height, p.dx * scale, p.dy * scale, p.dw * scale, p.dh * scale));
    const d = x.getImageData(0, 0, c.width, c.height);
    const data = new Uint8Array(d.data.buffer);
    post({ t: "crop", id, w: c.width, h: c.height, data }, [data.buffer]);
  } catch (e) {
    post({ t: "fail", id, page: parts[0]?.page ?? 0, error: String((e as Error)?.message ?? e) });
  }
}

// ------------------------------------------------------------ scaling

async function draw(b: ImageBitmap, j: TileJob): Promise<ImageBitmap> {
  // Scale and origin of the tile in source pixels.
  const kx = (j.fw * b.width) / j.W, ky = (j.fh * b.height) / j.H;
  const ox = j.fx * b.width + j.x * kx, oy = j.fy * b.height + j.y * ky;
  // Far past the scan's own resolution a smooth filter only adds halos: show the pixels.
  if (kx < 1 / 3 && ky < 1 / 3) return draw2d(b, ox, oy, kx, ky, j.w, j.h, true);
  if (j.quality === "sharp") {
    gl ??= Gpu.create();
    if (gl) {
      try {
        return await gl.scale(b, ox, oy, kx, ky, j.w, j.h);
      } catch (e) {
        console.warn("WebGL", e);
        gl = undefined; // Lost context: the next tile recreates it.
      }
    }
  }
  return draw2d(b, ox, oy, kx, ky, j.w, j.h, j.quality === "pixel");
}

function draw2d(b: ImageBitmap, ox: number, oy: number, kx: number, ky: number, w: number, h: number, nearest: boolean): ImageBitmap {
  const c = new OffscreenCanvas(w, h);
  const x = c.getContext("2d", { alpha: false })!;
  x.fillStyle = "#fff";
  x.fillRect(0, 0, w, h);
  x.imageSmoothingEnabled = !nearest;
  x.imageSmoothingQuality = "high";
  x.drawImage(b, -ox / kx, -oy / ky, b.width / kx, b.height / ky);
  return c.transferToImageBitmap();
}

let gl: Gpu | undefined | null;

const VERT = `#version 300 es
void main(){ vec2 p = vec2((gl_VertexID<<1)&2, gl_VertexID&2); gl_Position = vec4(p*2.-1., 0, 1); }`;
const FRAG = `#version 300 es
precision highp float; precision highp int;
uniform sampler2D src;
uniform bool vertical;   // axis being filtered
uniform float origin, step_; // source position of output pixel 0, source pixels per output pixel
uniform int size, other, height; // source size along the axis, offset along the other one, output height
out vec4 o;
float lanczos(float x){
  x = abs(x); if (x < 1e-4) return 1.; if (x >= 3.) return 0.;
  float p = 3.14159265358979 * x; return 3. * sin(p) * sin(p / 3.) / (p * p);
}
void main(){
  vec2 at = gl_FragCoord.xy;
  int across; float c;
  // The last pass flips vertically: GL counts rows from the bottom.
  if (vertical) { across = int(at.x); c = origin + (float(height) - at.y) * step_; }
  else { across = int(at.y) + other; c = origin + at.x * step_; }
  float f = max(step_, 1.), r = 3. * f;
  int a = int(ceil(c - r - .5)), b = int(floor(c + r - .5));
  vec4 sum = vec4(0); float total = 0.;
  for (int i = a; i <= b; i++) {
    float k = lanczos((float(i) + .5 - c) / f);
    int s = clamp(i, 0, size - 1);
    sum += k * texelFetch(src, vertical ? ivec2(across, s) : ivec2(s, across), 0);
    total += k;
  }
  vec4 v = clamp(sum / total, 0., 1.);
  o = vertical ? vec4(v.rgb + (1. - v.a), 1) : v; // transparent pages go on white paper
}`;

class Gpu {
  private textures = new Map<ImageBitmap, { tex: WebGLTexture; px: number }>();
  private mid: WebGLTexture;
  private fbo: WebGLFramebuffer;
  private loc: Record<string, WebGLUniformLocation | null> = {};
  readonly max: number;

  static create(): Gpu | null {
    try {
      const c = new OffscreenCanvas(16, 16);
      const g = c.getContext("webgl2", { alpha: false, antialias: false, depth: false, powerPreference: "high-performance" });
      return g && new Gpu(c, g);
    } catch (e) {
      console.warn("WebGL2 is not available", e);
      return null;
    }
  }
  private constructor(private c: OffscreenCanvas, private g: WebGL2RenderingContext) {
    const p = g.createProgram()!;
    for (const [type, code] of [[g.VERTEX_SHADER, VERT], [g.FRAGMENT_SHADER, FRAG]] as const) {
      const s = g.createShader(type)!;
      g.shaderSource(s, code);
      g.compileShader(s);
      if (!g.getShaderParameter(s, g.COMPILE_STATUS)) throw new Error(g.getShaderInfoLog(s) ?? "shader");
      g.attachShader(p, s);
    }
    g.linkProgram(p);
    g.useProgram(p);
    for (const n of ["vertical", "origin", "step_", "size", "other", "height"]) this.loc[n] = g.getUniformLocation(p, n);
    g.bindVertexArray(g.createVertexArray());
    this.mid = this.texture();
    this.fbo = g.createFramebuffer()!;
    this.max = Math.min(g.getParameter(g.MAX_TEXTURE_SIZE), 16384);
  }
  private texture(): WebGLTexture {
    const g = this.g, t = g.createTexture()!;
    g.bindTexture(g.TEXTURE_2D, t);
    for (const [k, v] of [[g.TEXTURE_MIN_FILTER, g.NEAREST], [g.TEXTURE_MAG_FILTER, g.NEAREST], [g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE], [g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE]])
      g.texParameteri(g.TEXTURE_2D, k, v);
    return t;
  }
  private upload(b: ImageBitmap): WebGLTexture {
    const hit = this.textures.get(b);
    if (hit) {
      this.textures.delete(b);
      this.textures.set(b, hit); // newest last
      return hit.tex;
    }
    const px = b.width * b.height;
    let sum = [...this.textures.values()].reduce((a, t) => a + t.px, px);
    for (const k of [...this.textures.keys()]) {
      if (sum < 50e6) break;
      sum -= this.textures.get(k)!.px;
      this.forget(k);
    }
    const g = this.g, tex = this.texture();
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, b);
    this.textures.set(b, { tex, px });
    return tex;
  }
  forget(b?: ImageBitmap) {
    const t = b && this.textures.get(b);
    if (t) {
      this.g.deleteTexture(t.tex);
      this.textures.delete(b!);
    }
  }

  async scale(b: ImageBitmap, ox: number, oy: number, kx: number, ky: number, w: number, h: number): Promise<ImageBitmap> {
    // Rows and columns the filter can touch.
    const span = (o: number, k: number, n: number, size: number) => {
      const r = 3 * Math.max(k, 1) + 2;
      const a = Math.max(0, Math.floor(o - r)), z = Math.min(size, Math.ceil(o + n * k + r));
      return [a, Math.max(1, z - a)];
    };
    let [x0, sw] = span(ox, kx, w, b.width), [y0, sh] = span(oy, ky, h, b.height);
    let part: ImageBitmap | undefined;
    if (b.width > this.max || b.height > this.max) {
      // Too big for one texture (very long webtoon strips): take only what this tile needs.
      part = await createImageBitmap(b, x0, y0, sw, sh);
      ox -= x0;
      oy -= y0;
      x0 = y0 = 0;
    }
    const src = part ?? b, g = this.g;
    const tex = this.upload(src);
    if (g.isContextLost()) throw new Error("context lost");

    // Pass 1: columns. Output is w × (rows the second pass needs).
    g.bindTexture(g.TEXTURE_2D, this.mid);
    g.texImage2D(g.TEXTURE_2D, 0, g.RGBA8, w, sh, 0, g.RGBA, g.UNSIGNED_BYTE, null);
    g.bindFramebuffer(g.FRAMEBUFFER, this.fbo);
    g.framebufferTexture2D(g.FRAMEBUFFER, g.COLOR_ATTACHMENT0, g.TEXTURE_2D, this.mid, 0);
    g.bindTexture(g.TEXTURE_2D, tex);
    this.pass(false, ox, kx, src.width, y0, sh, w, sh);

    // Pass 2: rows, into the canvas.
    if (this.c.width !== w) this.c.width = w;
    if (this.c.height !== h) this.c.height = h;
    g.bindFramebuffer(g.FRAMEBUFFER, null);
    g.bindTexture(g.TEXTURE_2D, this.mid);
    this.pass(true, oy - y0, ky, sh, 0, h, w, h);
    const out = this.c.transferToImageBitmap();
    if (part) {
      this.forget(part);
      part.close();
    }
    if (g.isContextLost()) throw new Error("context lost");
    return out;
  }
  private pass(vertical: boolean, origin: number, step: number, size: number, other: number, height: number, vw: number, vh: number) {
    const g = this.g, l = this.loc;
    g.uniform1i(l.vertical, +vertical);
    g.uniform1f(l.origin, origin);
    g.uniform1f(l.step_, step);
    g.uniform1i(l.size, size);
    g.uniform1i(l.other, other);
    g.uniform1i(l.height, height);
    g.viewport(0, 0, vw, vh);
    g.drawArrays(g.TRIANGLES, 0, 3);
  }
}
