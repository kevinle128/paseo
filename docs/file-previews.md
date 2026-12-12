# File previews

Built-in panels that show a workspace file as something other than source text. Each format gets one section. Both panels below are the text file panel with a Preview, so Source is one click away through the Preview | Source toggle.

## Preview workers

Paseo's own preview parsers run in workers: `workers/rtf.js` for rich text and `workers/large-text.js` for CSV and TSV. `scripts/copy-preview-engines.mjs` builds each one into the engine folder; Metro has no worker graph, so a worker cannot ship with the app bundle. When a worker does not load, dies or is blocked, Try again starts it from a fresh URL.

The parsers, the CSV delimiter detector, the table and the page view are ported from t3code under its MIT licence; see `packages/app/src/file-panels/preview/LICENSE.t3code`.

## Rich text (.rtf)

`.rtf` opens in the Rich text panel (`builtin:rtf`). On web and Electron the RTF document is its Preview. On iOS, Android and GPUI it is Source only, with no toggle: the document needs a DOM frame.

- **What renders.** Bold, italic, underline, strikethrough, superscript, subscript, footnotes, page breaks, tables as tab-separated lines, and the code pages of t3code's two tables (`\ansicpg`/`\cpg` and `\fcharset`, among them GB18030, Mac Cyrillic and Shift JIS) plus any other `windows-<n>` page. One page shows at a time, with a page bar when there is more than one.
- **What never renders.** Pictures, OLE objects, shapes, headers and footers, and field links (`\fldinst` is dropped, the result text stays). The page HTML goes through DOMPurify into a frame with `sandbox=""` and a CSP of `default-src 'none'`, so nothing in a file runs or loads a URL.
- **Parser.** `openRtf` runs in `workers/rtf.js`.
- **Reads.** The Preview parses the text the text file panel already read for Source. The 8 MiB cap is on that one read, with Load anyway, so for an 8 to 50 MiB file on a remote host Source also waits for Load anyway. The desktop app's own local daemon has no cap. A file over 50 MiB shows "This file is too large to display" before any read.
- **Failures.** Every failure view offers Download. A worker failure shows "The preview engine could not be loaded" with Try again.
- **Limits.** A binary `.rtf` (raw 8-bit text that is not UTF-8, or `\bin` data with NUL bytes in the first 8 KiB) shows "Binary preview unavailable" with Download. A leading UTF-8 BOM is ignored. An invalid UTF-8 byte after the first 8 KiB shows as a replacement character. An empty `.rtf` shows its size as "0 B", where t3code shows "0 bytes".
- **`\bin` data past 8 KiB.** The Preview parses the file as text after a UTF-8 round trip. Raw `\bin` bytes that are not valid UTF-8 change in that trip, so the `\bin` length no longer matches and the file shows as damaged, with Download. Source still works.

## CSV and TSV

`.csv` and `.tsv` open in the Table panel (`builtin:table`), with the table as its Preview on every platform. A line target such as `data.csv:40` opens Source.

- **Delimiter.** The extension picks comma or tab. For a `.csv`, the parser reads the first records outside quotes and switches to semicolons when the header and records say so. The same detector runs in the window and in the worker.
- **Web and Electron.** The window paints the first 16 KiB at once, then `workers/large-text.js` indexes the whole text and serves pages of 32 rows to a virtual table (sticky header, row numbers, up to 1,024 columns). Select all plus Copy copies the whole file. Each open table keeps its index worker and the file text in memory until its tab unmounts. The worker speaks its own streaming `postMessage` protocol and does not use `serveWorker`, because it sends meta and page updates that nobody requested while it indexes.
- **iOS, Android, GPUI.** A bounded table of the first 100 rows and 30 columns, with a notice when it is cut. Source shows the rest.
- **Reads.** The table reads nothing itself. It shows the text the text file panel already read for Source, so the size limits are the Source limits: 50 MiB on web, Electron and GPUI, 10 MiB on iOS and Android. A file over the limit shows "This file is too large to display".
- **Encoding.** The daemon reports a file that is not UTF-8 as binary, so a CP949 or GBK `.csv` shows "Binary preview unavailable". Legacy encodings need the byte read of the large-text preview.
- **Plugins.** A plugin panel that claims `csv` or `tsv` is no longer the default when the user has no saved association. Table is, and "Open with" still offers the plugin.
- **Failures.** A record over 1 MiB, a NUL byte after the daemon's 8 KiB sniff, more than 5 million records, or a worker that does not load each show their failure with Try again.
