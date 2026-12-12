# File previews

Built-in panels that show a workspace file as something other than source text. Each format gets one section.

## Rich text (.rtf)

`.rtf` opens in the Rich text panel (`builtin:rtf`). On web and Electron it is the text file panel with the RTF document as its Preview, so Source is one click away through the Preview | Source toggle. On iOS, Android and GPUI it is Source only, with no toggle: the document needs a DOM frame.

- **What renders.** Bold, italic, underline, strikethrough, superscript, subscript, footnotes, page breaks, tables as tab-separated lines, and the code pages of t3code's two tables (`\ansicpg`/`\cpg` and `\fcharset`, among them GB18030, Mac Cyrillic and Shift JIS) plus any other `windows-<n>` page. One page shows at a time, with a page bar when there is more than one.
- **What never renders.** Pictures, OLE objects, shapes, headers and footers, and field links (`\fldinst` is dropped, the result text stays). The page HTML goes through DOMPurify into a frame with `sandbox=""` and a CSP of `default-src 'none'`, so nothing in a file runs or loads a URL.
- **Parser.** `openRtf` runs in `workers/rtf.js`, built by `scripts/copy-preview-engines.mjs` into the engine folder. Metro has no worker graph, so the worker cannot ship with the app bundle.
- **Reads.** The Preview parses the text the text file panel already read for Source. The 8 MiB cap is on that one read, with Load anyway, so for an 8 to 50 MiB file on a remote host Source also waits for Load anyway. The desktop app's own local daemon has no cap. A file over 50 MiB shows "This file is too large to display" before any read.
- **Failures.** Every failure view offers Download. A worker that does not load, dies or is blocked shows "The preview engine could not be loaded" with Try again, which starts the worker from a fresh URL.
- **Limits.** A binary `.rtf` (raw 8-bit text that is not UTF-8, or `\bin` data with NUL bytes in the first 8 KiB) shows "Binary preview unavailable" with Download. A leading UTF-8 BOM is ignored. An invalid UTF-8 byte after the first 8 KiB shows as a replacement character. An empty `.rtf` shows its size as "0 B", where t3code shows "0 bytes".
- **`\bin` data past 8 KiB.** The Preview parses the file as text after a UTF-8 round trip. Raw `\bin` bytes that are not valid UTF-8 change in that trip, so the `\bin` length no longer matches and the file shows as damaged, with Download. Source still works.

The parser and the page view are ported from t3code under its MIT licence; see `packages/app/src/file-panels/preview/LICENSE.t3code`.
