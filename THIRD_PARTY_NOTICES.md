# Third-party notices

APBC Manga itself is MIT-licensed. It ships or builds with the following components,
each under its own license.

| Component | Where | License |
|---|---|---|
| PP-OCR text detection and English recognition models (PaddleOCR), ONNX exports from [ppu-paddle-ocr-models](https://github.com/PT-Perkasa-Pilar-Utama/ppu-paddle-ocr-models) | `core/models/` | Apache-2.0 |
| [unrar.rs](https://github.com/muja/unrar.rs) `unrar_sys` with a small build patch | `vendor/unrar_sys/` | MIT OR Apache-2.0 |
| UnRAR source by Alexander Roshal | `vendor/unrar_sys/vendor/unrar/` | UnRAR license (`license.txt`): extraction only, may not be used to create RAR archives |
| [pdf.js](https://github.com/mozilla/pdf.js) | npm `pdfjs-dist` | Apache-2.0 |
| [Golos Text](https://github.com/googlefonts/golos-text) font | npm `@fontsource-variable/golos-text` | OFL-1.1 |
| [Comic Neue](https://github.com/crozynski/comicneue) font | npm `@fontsource/comic-neue` | OFL-1.1 |
| [Tauri](https://tauri.app), [rten](https://github.com/robertknight/rten) and other crates | Cargo dependencies | MIT / Apache-2.0 |

Reading modes were inspired by [yomikiru](https://github.com/mienaiyami/yomikiru) (MIT);
no code was copied from it.

**Chrome Screen AI** is a proprietary Google library. It is not part of this repository
or of the release binaries. The app can use a copy that Chrome has already downloaded,
or download it from Google's public package server when the user asks it to.

**Google Translate** is used through its ordinary public web page in a separate window.
No API and no keys are involved; the page's own terms apply.
