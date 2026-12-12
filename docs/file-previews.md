# File previews

Built-in panels that show a workspace file as something other than source text. Each format gets one section.

## CSV and TSV

`.csv` and `.tsv` open in the Table panel (`builtin:table`). It is the text file panel with the table as its Preview, so Source is one click away through the Preview | Source toggle. A line target such as `data.csv:40` opens Source.

- **Delimiter.** The extension picks comma or tab. For a `.csv`, the parser reads the first records outside quotes and switches to semicolons when the header and records say so. The same detector runs in the window and in the worker.
- **Web and Electron.** The window paints the first 16 KiB at once, then a module worker indexes the whole text and serves pages of 32 rows to a virtual table (sticky header, row numbers, up to 1,024 columns). Select all plus Copy copies the whole file. The worker is built by `scripts/copy-preview-engines.mjs` into the engine folder; Metro has no worker graph, so it cannot be bundled with the app. Each open table keeps its index worker and the file text in memory until its tab unmounts. The worker speaks its own streaming `postMessage` protocol and does not use `serveWorker`, because it sends meta and page updates that nobody requested while it indexes.
- **iOS, Android, GPUI.** A bounded table of the first 100 rows and 30 columns, with a notice when it is cut. Source shows the rest.
- **Reads.** The table reads nothing itself. It shows the text the text file panel already read for Source, so the size limits are the Source limits: 50 MiB on web, Electron and GPUI, 10 MiB on iOS and Android. A file over the limit shows "This file is too large to display".
- **Encoding.** The daemon reports a file that is not UTF-8 as binary, so a CP949 or GBK `.csv` shows "Binary preview unavailable". Legacy encodings need the byte read of the large-text preview.
- **Plugins.** A plugin panel that claims `csv` or `tsv` is no longer the default when the user has no saved association. Table is, and "Open with" still offers the plugin.
- **Failures.** A record over 1 MiB, a NUL byte after the daemon's 8 KiB sniff, more than 5 million records, or a worker that does not load each show their failure with Try again. Try again starts the worker from a fresh URL.

The parser, the detector and the table are ported from t3code under its MIT licence; see `packages/app/src/file-panels/preview/LICENSE.t3code`.
