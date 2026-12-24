<h1 align="center">APBC Manga</h1>

A manga reader for Windows for people who learn a language by reading. Press a key and click a
speech bubble: its text is recognized and opened in Google Translate right next to the page. Click
a word in it to look it up, save it, and review it later with the panel it came from.

![A manga page with a translated bubble; an expression picked from its phrase is translated in the sidebar](docs/reader.png)

<sub>Page from *Bocchi the Rock!* vol. 1 by Aki Hamazi, English edition by Yen Press.</sub>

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
- Fit to page, width, height or 1:1. Ctrl+wheel zooms around the cursor with no fixed limit
  (up to 32 screen pixels per scan pixel), in every mode including the strip; a zoomed page
  can be dragged anywhere, and one click on the zoom badge (or `0`) brings back the whole page.
- Remembers the position in every book and the view settings for every series, and moves
  on to the next chapter in the same folder.
- An overview of all pages (`P`) to jump around in a book; pages with saved words are marked.
- Background colour, brightness, contrast, warm tone, grayscale and invert.

**Library**
- The start screen picks up where you stopped: the last book with its cover, the other books
  in progress, and everything read so far grouped by series (a folder of chapters), with
  search (`Ctrl+F` or `/`), filters for books in progress and finished ones, and sorting.
- A folder shows its chapters with what is read, in progress and new, and a button for the
  next chapter. Folders can be added to the library to keep them one click away.
- Every book has a menu (the `⋯` button, a right click or the menu key): read from the start,
  mark as read or unread, show in Explorer, remove from the library (`Delete`, with Undo).
  Removing only forgets the reading history; files on disk are never deleted.
- Books that were moved or deleted are marked "Not found" and can all be removed at once.

**Translation**
- `E`, then click a speech bubble: the text around the click is read and the bubble is found by
  itself. Or draw around any text. With the right mouse button no key is needed: click or draw.
  The next one can be chosen right away: the open translation is simply replaced. The outline
  stays on its page through scrolling and zooming.
- While you are drawing a selection (left button held), hold `Ctrl` to move the whole box
  instead of resizing it, so a box that started a little off can be put onto the bubble without
  starting over. Let go of `Ctrl` to go on resizing from the new place.
- Built-in OCR: PP-OCR models (about 10 MB) inside the executable, running on the CPU
  through [rten](https://github.com/robertknight/rten). Works offline, typically 0.1 to 0.4 s
  per selection.
- Optional [Chrome Screen AI](https://chromium.googlesource.com/chromium/src/+/main/services/screen_ai/):
  the app uses Chrome's copy when it finds one, or downloads it from Google on request.
  It runs in a helper process, and the built-in engine takes over if it fails.
- Lines of a bubble are joined into sentences, bubbles are ordered in reading direction,
  and all-caps lettering is converted to normal case, which Google translates noticeably better.
- The ordinary Google Translate page in a sidebar built into the reader window (left or right,
  drag its edge to resize), in a separate window that opens next to the first selection and
  then stays wherever you put it, or in the default browser. `T` moves it between the
  sidebar and the window. No API keys, no accounts. It never takes the keyboard away from
  the reader.
- Optional dark theme for the translation window: Google's own dark scheme when the page
  provides one, otherwise a lightweight inverting filter in the spirit of Dark Reader.

**Learning**
- The recognized phrase is shown as a speech bubble above the translation. Click a word to look it
  up (as a translation or in Google's dictionary), or drag over several for an expression.
- `L` reads the phrase or the word aloud with a voice installed in Windows, at the speed you choose.
- The star (`Q`) saves it to **Words** with its translation, the sentence, a picture of the bubble
  and a link back to the page.
- Words come back for review after 1, 3, 7, 14, 30, 90 and 180 days while you remember them, and
  from the beginning when you do not. Everything translated lately is listed there too.
- "Export to Anki" writes a text file to Downloads that Anki imports as it is.

Every key and mouse button can be reassigned in Settings → Keys.

## Default keys

| Action | Key |
|---|---|
| Translate a bubble or an area | `E`, then click or drag; or the right button alone |
| Read aloud, save to Words | `L`, `Q` |
| Words, all pages of the book | `N`, `P` |
| Move the box while drawing it | Hold `Ctrl` with the mouse button down |
| Translation in the sidebar / in a window | `T` |
| Turn pages | `←` `→`, `A` `D`, `Page Up` `Page Down`, mouse wheel, click on the page edges |
| Down a screen, then next page | `Space` (`Shift+Space` back) |
| Single / Spread / Auto / Strip | `1` `2` `3` `4` |
| Reading direction, shift spread, fit | `R`, `X`, `Z` |
| Zoom | `Ctrl+wheel`, `+` `−`, `0` to reset |
| Previous / next chapter | `[` `]` |
| Settings, full screen, open file | `O`, `F` or `F11`, `Ctrl+O` |
| Close translation or panels | `Esc` |

## Install

Download `APBC-Manga.exe` and `WebView2Loader.dll` from Releases, keep them in the same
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
| `src/` | UI in plain TypeScript, no framework. `reader.ts` reading modes, `layout.ts` page maths, `render.worker.ts` GPU scaling, `ocrtext.ts` turning OCR fragments into sentences, `panel.ts` settings, `phrase.ts` the recognized phrase, `notebook.ts` and `words.ts` saved words |
| `core/` | Rust core with no UI: `book.rs` archives and folders, `shelf.rs` folder browsing, `ocr/builtin.rs` built-in OCR, `ocr/screenai.rs` Screen AI helper process |
| `core/models/` | ONNX models for the built-in OCR |
| `src-tauri/` | The Tauri app: commands, the `manga://` page protocol, and the translation sidebar and window (`translator.rs`, with `translator.js` running inside the Google page; the sidebar frame is `src/dock.ts`) |
| `vendor/unrar_sys/` | UnRAR bindings with a small cross-compilation patch |
| `tests/` | Node tests for the pure TypeScript modules |

## Privacy

Pages never leave the computer: OCR runs locally. Only the recognized text is sent, to
Google Translate, when you translate a bubble or a word. Saved words stay in the app's folder. The Google page runs in its own window
without access to the app's files or commands.

## Credits

Vibe-coded by adoria together with [Claude](https://claude.ai) (Anthropic): Claude wrote the
code, adoria directed and tested it.

## License

MIT, see [LICENSE](LICENSE). Bundled models and libraries are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
