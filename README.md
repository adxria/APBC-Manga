# APBCmanga

A fast manga reader for Windows with on-page translation. Press a key, draw a box around a
speech bubble, and the text is recognized and opened in Google Translate right next to it.

![Reader with the settings panel](docs/reader.png)

## Features

**Reading**
- Opens CBZ / ZIP, CBR / RAR, CB7 / 7z, CBT / TAR, EPUB, PDF and plain folders of images.
  Formats are detected by content, so a `.cbr` that is really a ZIP still opens.
- Single page, two-page spreads, an automatic mode that picks spreads on wide windows,
  and a continuous vertical strip for webtoons (chosen automatically for very tall pages).
- Right-to-left or left-to-right, cover on its own, wide pages kept whole or split in half,
  and a key to shift the spread pairing by one page.
- Sharp scaling: pages are resampled with a two-pass Lanczos filter on the GPU at exact
  device pixels, which avoids the blur and screentone moiré of ordinary browser scaling.
- Neighbouring pages are decoded in advance, so turning a page is instant. Large archives
  are read page by page and never fully unpacked into memory.
- Fit to page, width, height or 1:1, Ctrl+wheel zoom around the cursor, drag to pan.
- Remembers the position in every book and the view settings for every series, and moves
  on to the next chapter in the same folder.
- Background colour, brightness, contrast, warm tone, grayscale and invert.

**Translation**
- `E` (or holding the right mouse button) to select an area of the page. The next selection
  can be made right away: the open translation is simply replaced. The outline stays on its
  page through scrolling and zooming.
- Built-in OCR: PP-OCR models (about 10 MB) inside the executable, running on the CPU
  through [rten](https://github.com/robertknight/rten). Works offline, typically 0.1 to 0.4 s
  per selection.
- Optional [Chrome Screen AI](https://chromium.googlesource.com/chromium/src/+/main/services/screen_ai/):
  the app uses Chrome's copy when it finds one, or downloads it from Google on request.
  It runs in a helper process, and the built-in engine takes over if it fails.
- Lines of a bubble are joined into sentences, bubbles are ordered in reading direction,
  and all-caps lettering is converted to normal case, which Google translates noticeably better.
- The ordinary Google Translate page in a small window next to the selection, as a sidebar
  (`T` switches between the two), or in the default browser. No API keys, no accounts.
  The window never takes the keyboard away from the reader.
- Optional dark theme for the translation window: Google's own dark scheme when the page
  provides one, otherwise a lightweight inverting filter in the spirit of Dark Reader.

Every key and mouse button can be reassigned in Settings → Keys.

## Default keys

| Action | Key |
|---|---|
| Select and translate | `E`, or drag with the right mouse button |
| Translation next to selection / sidebar | `T` |
| Turn pages | `←` `→`, `A` `D`, `Page Up` `Page Down`, mouse wheel, click on the page edges |
| Down a screen, then next page | `Space` (`Shift+Space` back) |
| Single / Spread / Auto / Strip | `1` `2` `3` `4` |
| Reading direction, shift spread, fit | `R`, `X`, `Z` |
| Zoom | `Ctrl+wheel`, `+` `−`, `0` to reset |
| Previous / next chapter | `[` `]` |
| Settings, full screen, open file | `O`, `F` or `F11`, `Ctrl+O` |
| Close translation or panels | `Esc` |

## Install

Download `APBCmanga.exe` and `WebView2Loader.dll` from Releases, keep them in the same
folder and run the exe. Nothing else is needed on Windows 10 and 11; if the WebView2
runtime is missing, the app opens Microsoft's download page.

## Build

Requirements: [Rust](https://rustup.rs) (stable) and [Node.js](https://nodejs.org) 22 or newer.

```sh
npm install
npx tauri dev        # run with hot reload
npx tauri build      # target/release/apbcmanga.exe and an NSIS installer
npm test             # layout and text-assembly tests
cargo test --workspace
```

### Cross-compiling from Linux

The Windows executable can be built on Linux with mingw-w64 (see `.cargo/config.toml` and
`vendor/README.md`):

```sh
rustup target add x86_64-pc-windows-gnu
sudo apt install gcc-mingw-w64-x86-64 g++-mingw-w64-x86-64
npm install && npm run build
cargo build --release --target x86_64-pc-windows-gnu -p apbcmanga
```

The result is `target/x86_64-pc-windows-gnu/release/apbcmanga.exe`, with
`WebView2Loader.dll` next to it.

### Trying the UI in a browser

`core/examples/devserver.rs` serves the built UI against the real Rust core without Tauri,
which is handy for UI work and automated tests:

```sh
npm run build
cargo run --release -p apbc-core --example devserver -- dist 5180 path/to/chapter.cbz
```

## Project layout

| Path | Contents |
|---|---|
| `src/` | UI in plain TypeScript, no framework. `reader.ts` reading modes, `layout.ts` page maths, `render.worker.ts` GPU scaling, `ocrtext.ts` turning OCR fragments into sentences, `panel.ts` settings |
| `core/` | Rust core with no UI: `book.rs` archives and folders, `shelf.rs` folder browsing, `ocr/builtin.rs` built-in OCR, `ocr/screenai.rs` Screen AI helper process |
| `core/models/` | ONNX models for the built-in OCR |
| `src-tauri/` | The Tauri app: commands, the `manga://` page protocol, and the translation window (`translator.rs`) |
| `vendor/unrar_sys/` | UnRAR bindings with a small cross-compilation patch |
| `tests/` | Node tests for the pure TypeScript modules |

## Privacy

Pages never leave the computer: OCR runs locally. Only the recognized text is sent, to
Google Translate, when you make a selection. The Google page runs in its own window
without access to the app's files or commands.

## Credits

Vibe-coded by adoria together with [Claude](https://claude.ai) (Anthropic): Claude wrote the
code, adoria directed and tested it.

## License

MIT, see [LICENSE](LICENSE). Bundled models and libraries are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
