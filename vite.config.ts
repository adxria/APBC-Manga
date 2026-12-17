import { cpSync, existsSync } from "node:fs";
import { defineConfig } from "vite";

// PDF scans often use JPEG2000/JBIG2, whose decoders pdf.js loads as separate files.
for (const d of ["wasm", "standard_fonts", "cmaps"])
  if (!existsSync(`public/pdfjs/${d}`)) cpSync(`node_modules/pdfjs-dist/${d}`, `public/pdfjs/${d}`, { recursive: true });

export default defineConfig({
  build: { target: "chrome120", chunkSizeWarningLimit: 2000 },
  worker: { format: "es" },
  server: { port: 5173, strictPort: true },
});
