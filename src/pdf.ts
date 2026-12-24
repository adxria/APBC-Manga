// PDF pages are drawn by pdf.js into bitmaps and then go through the same scaler as images.
import type { BookInfo, PageMeta } from "./backend.ts";
import { api } from "./backend.ts";
import type { PageSource } from "./renderer.ts";

/** Long side of a drawn page: enough for a 4K screen without eating all memory. */
const LONG = 3000;

export async function openPdf(book: BookInfo): Promise<{ pages: PageMeta[]; source: PageSource; close(): void }> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).href;
  const transport = new (class extends pdfjs.PDFDataRangeTransport {
    requestDataRange(begin: number, end: number) {
      api.readRange(book.id, begin, end - begin).then((d) => this.onDataRange(begin, new Uint8Array(d)), console.error);
    }
  })(book.bytes, null);
  const at = new URL("pdfjs/", document.baseURI).href;
  const task = pdfjs.getDocument({
    range: transport, rangeChunkSize: 1 << 18, disableAutoFetch: true, disableStream: true,
    wasmUrl: at + "wasm/", standardFontDataUrl: at + "standard_fonts/", cMapUrl: at + "cmaps/", cMapPacked: true,
  });
  const doc = await task.promise.catch((e) => {
    throw e?.name === "PasswordException" ? "This PDF is password-protected" : `This PDF is damaged: ${e?.message ?? e}`;
  });
  const size = async (n: number) => {
    const v = (await doc.getPage(n)).getViewport({ scale: 1 });
    const k = LONG / Math.max(v.width, v.height);
    return { w: Math.round(v.width * k), h: Math.round(v.height * k) };
  };
  const first = await size(1);
  // Other sizes are assumed equal and corrected when a page is drawn.
  const pages = Array.from({ length: doc.numPages }, (_, i) => ({ name: `p. ${i + 1}`, ...first }));
  return {
    pages,
    source: {
      async draw(i, width) {
        const p = await doc.getPage(i + 1);
        const full = await size(i + 1), k = width ? Math.min(1, width / full.w) : 1;
        const w = Math.max(1, Math.round(full.w * k)), h = Math.max(1, Math.round(full.h * k));
        const canvas = new OffscreenCanvas(w, h);
        const ctx = canvas.getContext("2d", { alpha: false })!;
        const viewport = p.getViewport({ scale: w / p.getViewport({ scale: 1 }).width });
        await p.render({ canvasContext: ctx as unknown as CanvasRenderingContext2D, canvas: null, viewport, background: "#fff" }).promise;
        p.cleanup();
        return canvas.transferToImageBitmap();
      },
    },
    close: () => void task.destroy(),
  };
}
