# File previews

Built-in panels that show a workspace file as something other than source text. Each format gets one section; [Large text](#large-text) covers plain text files that are too big for the Source view. The Rich text, Notebook, Table and Mermaid panels are the text file panel with a Preview, so Source is one click away through the Preview | Source toggle. The Word, PowerPoint, Excel, OpenDocument text, OpenDocument spreadsheet, OpenDocument presentation, EPUB, PDF, Font, Image, Audio, Video, SQLite and Archive panels open binary files and have no Source.

## Preview workers

Paseo's own preview code runs in workers: `workers/rtf.js` for rich text, `workers/notebook.js` for Jupyter notebooks, `workers/large-text.js` for CSV, TSV and large text, `workers/office-prepare.js` plus `workers/word-document.js` for Word, `workers/office-prepare.js` plus `workers/presentation.js` for PowerPoint, `workers/office-prepare.js` plus `workers/spreadsheet.js` for Excel, `workers/open-document.js` for OpenDocument text, spreadsheets and presentations, `workers/epub.js` for EPUB, `workers/image-decode.js` for HEIC, HEIF and TIFF, `workers/sqlite.js` for SQLite, and `workers/archive.js` for archives. `scripts/copy-preview-engines.mjs` builds each one into the engine folder; Metro has no worker graph, so a worker cannot ship with the app bundle. When a worker does not load, dies or is blocked, the failure is "The preview engine could not be loaded", and Try again starts it from a fresh URL.

- **Licences.** A worker bundle carries the licence of every package it bundles under `workers/licenses/<pkg>/`. The build fails when a bundled package is not in the worker's `licensePackages` list, so a new dependency of a worker needs a line there. A package that ships no licence file gets its text from `packages/app/src/file-panels/preview/LICENSE.<pkg>` (now `LICENSE.saxes` and `LICENSE.nodable-entities`). Each worker entry carries a `/*! ... */` notice that survives minification and points at `LICENSE.t3code` or `LICENSE.opencode` in the version folder.
- **Engine imports.** A worker never bundles an `@betteroffice/*` engine. `workerEngineImports` in the copy script maps each engine import to its copied file by relative URL (`../docx/...`): the engine finds its WASM with `new URL(..., import.meta.url)`, and a bundled copy would break that URL and load a second font package. `workers/open-document.js` imports `xlsx/headless.js` the same way, for the text of a copied sheet.

The parsers, the CSV delimiter detector, the table, the page view, the Office shell, the spreadsheet grid, the Mermaid file guard and the image decoder are ported from t3code under its MIT licence; see `packages/app/src/file-panels/preview/LICENSE.t3code`.

## Word (.docx)

`.docx` opens in the Word panel (`builtin:docx`). `.docm`, `.dotx` and `.doc` are not previewed. The engine is `@betteroffice/docx` 0.6.1.

| Platform      | Result                                                                            |
| ------------- | --------------------------------------------------------------------------------- |
| Web, Electron | Page viewer with a selectable text layer, links, a page count and a password form |
| iOS, Android  | "Open in another app" through the share sheet                                     |
| GPUI          | "Save a copy" through the Save dialog                                             |

- **Workers.** `office-prepare` bounds the archive and opens an encrypted container. `word-document` lays out and paints pages.
- **Reads.** The panel reads the bytes with a 50 MiB cap and Load anyway. The desktop app's own local daemon has no cap. Load anyway lifts the read cap only: a document whose expanded size is over 50 MiB still fails with "The expanded document is too large to preview safely", the same limit t3code applies.
- **New versions.** The panel prepares one byte array per mount and mounts it under `bytesKey(bytes)`, so a new file version never shows the error, password prompt or pages of the old one.
- **Zip patch.** `@zip.js/zip.js` runs with a patch (`patches/@zip.js+zip.js+2.25.0.patch`, applied by `scripts/postinstall-patches.mjs`). It refuses to import a codec from a URL, so a worker never loads code the app did not bundle, and it makes `entry.arrayBuffer` return the read promise directly.
- **Failures.** Every failure view offers Download.
- **Limits.** A paragraph that mixes Hangul and Chinese shows boxes for the Chinese glyphs, because the engine's font fallback picks only the Korean face.

## PowerPoint (.pptx)

`.pptx` opens in the PowerPoint panel (`builtin:pptx`). `.ppsx`, `.potx`, `.pptm` and `.ppt` are not previewed. The engine is `@betteroffice/pptx` 0.6.1.

| Platform      | Result                                                                                                   |
| ------------- | -------------------------------------------------------------------------------------------------------- |
| Web, Electron | Column of slides with "Slide N of M", Previous and Next, speaker notes, hidden-slide mark, password form |
| iOS, Android  | "Open in another app" through the share sheet                                                            |
| GPUI          | "Save a copy" through the Save dialog                                                                    |

- **Workers.** `office-prepare` bounds the archive and opens an encrypted container. `presentation` opens the deck, loads its fonts and paints one slide per call to an `ImageBitmap`. An SVG picture is rasterized in the window and sent back to the worker, which paints the slide again. The worker bundles `zod` to read the engine's inspection; the engine and the fonts stay the copied files.
- **Reads.** The panel reads the bytes with a 50 MiB cap and Load anyway. The desktop app's own local daemon has no cap. Load anyway lifts the read cap only: a deck whose expanded entries pass 50 MiB still fails with "The expanded document is too large to preview safely".
- **Limits.** A slide bitmap is at most 3840 × 2160 pixels and 16384 on a side. A deck of 0 or more than 500 slides shows "Preview limited to presentations with 1 to 500 slides."
- **New versions.** The panel mounts the viewer under `bytesKey(bytes)`, so a new file version never shows the error, password prompt or slides of the old one.
- **Failures.** Every failure view offers Download. A browser with no fonts in workers shows "This browser has no fonts in workers".

## OpenDocument text (.odt)

`.odt` opens in the OpenDocument text panel (`builtin:odt`). `.ott`, `.fodt` and `.sxw` are not previewed.

| Platform      | Result                                                                                   |
| ------------- | ---------------------------------------------------------------------------------------- |
| Web, Electron | Paged document view, a page count and a password form; the notice says layout may differ |
| iOS, Android  | "Open in another app" through the share sheet                                            |
| GPUI          | "Save a copy" through the Save dialog                                                    |

- **Worker.** `open-document` bounds the zip (2,048 entries, 50 MiB expanded, 8 MiB per XML part), decrypts an ODF 1.2 encrypted file with the password the user types, and renders `content.xml` to page HTML. It replies with a document, a password request or a coded failure. The window gives it 30 seconds, again after each password, and the password never leaves the worker.
- **Reads.** The panel reads the bytes with a 50 MiB cap and Load anyway. The desktop app's own local daemon has no cap. Load anyway lifts the read cap only: a file whose expanded size is over 50 MiB still fails with "The expanded document is too large to preview safely".
- **What renders.** Headings, paragraphs, character formatting, lists with their number format and start value, tables with repeated rows and cells, footnotes and endnotes after the page, and images stored in the file (PNG, JPEG, GIF, WebP up to 4 MiB and 16,777,216 pixels).
- **What never renders.** Links (the text stays), images that point outside the file, embedded objects, macros, comments, tracked changes, hidden text and sections. XML with a DOCTYPE that has an internal subset or an entity is refused. The page HTML goes through DOMPurify into a frame with `sandbox=""` and a CSP of `default-src 'none'`, so nothing in a file runs or loads a URL.
- **Failures.** Every failure view offers Download. A worker failure shows "The preview engine could not be loaded" with Try again. A damaged file shows its own text, for example "This is not a readable ZIP archive."
- **Limits.** Layout, fonts, page breaks and embedded objects differ from the original, as the notice says. A whole-package ODF 1.3 encrypted file shows "uses encryption that the preview cannot open".

## OpenDocument spreadsheet (.ods)

`.ods` opens in the OpenDocument spreadsheet panel (`builtin:ods`). `.ots`, `.fods` and `.sxc` are not previewed.

| Platform      | Result                                                                                                                            |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Web, Electron | Sheet bar (Previous sheet, a sheet picker, Next sheet), counts, a notice, the sheets in the shared virtual table, a password form |
| iOS, Android  | "Open in another app" through the share sheet                                                                                     |
| GPUI          | "Save a copy" through the Save dialog                                                                                             |

- **Worker.** The same `open-document` worker as OpenDocument text, with the zip bounds, decryption and failures described there. It keeps the parsed workbook, sends the first 32 rows of each sheet, then 32-row pages as the user scrolls (`sheet-page`) and the text of one sheet for Copy (`sheet-copy`, built with `toTsv` from `xlsx/headless.js`). The window keeps the worker alive while a sheet is shown and caches 12 pages.
- **Reads.** The panel reads the bytes with a 50 MiB cap and Load anyway. The desktop app's own local daemon has no cap. Load anyway lifts the read cap only: a file whose expanded size is over 50 MiB still fails with "The expanded document is too large to preview safely".
- **What renders.** Cell text only, as Calc saved it: the paragraph text of a cell, or its typed value when it has no paragraph. Hidden sheets, rows and columns are dropped, and the row and column labels keep their real positions. A sheet shows at most 500 rows and 50 columns (the notice says so), and a workbook has 1 to 100 sheets, a cell up to 10,000 characters and 8 MiB of text in all.
- **Copy.** Select all and Copy in the table copies every row of the sheet as TSV. A cell that starts with `=`, `+`, `-`, `@`, tab or a line break gets a leading `'`, except a number cell whose text is a signed number. The worker builds the text after the first rows arrive; a copy before it is ready leaves the clipboard unchanged and shows "Preparing this sheet for copying" instead of copying only the rows on screen. Press Copy again.
- **What never renders.** Formulas (nothing is calculated), link targets (the text stays), charts, images, drawings, comments, macros and cell formatting. The table shows text only, so nothing in a file runs or loads a URL.
- **Sheets.** The picker is a scrollable menu, so every sheet of a 100-sheet workbook can be chosen. An error from a sheet request replaces the table with the failure view.
- **Encryption.** An ODF 1.2 file with encrypted parts asks for a password. A whole-package ODF 1.3 encrypted file shows "uses encryption that the preview cannot open" with no password prompt.
- **Failures.** Every failure view offers Download.
- **Limits.** No formatting, number formats, charts or images; the first 500 rows and 50 columns of a sheet only.

## OpenDocument presentation (.odp)

`.odp` opens in the OpenDocument presentation panel (`builtin:odp`). `.otp`, `.fodp` and `.sxi` are not previewed.

| Platform      | Result                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Web, Electron | Paged view with one slide per page, "Slide N of M", a slide count and a password form; the notice says layout may differ |
| iOS, Android  | "Open in another app" through the share sheet                                                                            |
| GPUI          | "Save a copy" through the Save dialog                                                                                    |

- **Worker.** The same `open-document` worker as OpenDocument text, with the zip bounds, decryption and failures described there. A presentation may have 500 slides at most.
- **Reads.** The panel reads the bytes with a 50 MiB cap and Load anyway. The desktop app's own local daemon has no cap. Load anyway lifts the read cap only: a file whose expanded size is over 50 MiB still fails with "The expanded document is too large to preview safely".
- **What renders.** The text and in-file raster images of each slide (PNG, JPEG, GIF, WebP up to 4 MiB and 16,777,216 pixels), bullet levels, bold, italic, underline, strikethrough, raised and lowered text from the shape's drawing style or the placeholder's presentation style, and slide-number fields. A slide named in the file keeps its name as the frame title.
- **What never renders.** Speaker notes, master pages, objects on a layer hidden on screen, shapes hidden on screen, links (the text stays), embedded objects, macros, animations and transitions. The same sanitiser, sandboxed frame (`sandbox=""`) and CSP of `default-src 'none'` as OpenDocument text apply, so nothing in a file runs or loads a URL.
- **Failures.** Every failure view offers Download.
- **Limits.** Text and images only: slide layout, positions, backgrounds, shapes and charts are not drawn. Hidden slides are shown.

## Excel (.xlsx)

`.xlsx` opens in the Excel panel (`builtin:xlsx`). `.xlsm`, `.xltx` and `.xls` are not previewed. The engine is `@betteroffice/xlsx` 0.6.1.

| Platform      | Result                                                     |
| ------------- | ---------------------------------------------------------- |
| Web, Electron | Sheet grid with sheet tabs, cell selection, links and copy |
| iOS, Android  | "Open in another app" through the share sheet              |
| GPUI          | "Save a copy" through the Save dialog                      |

- **Workers.** `office-prepare` bounds the archive and the cells of each sheet before the engine pads them, and reads the workbook's digit width and theme fonts; the "Preview limited" notice shows when it cut a sheet. `spreadsheet` opens the workbook with `@betteroffice/xlsx` and `@betteroffice/xlsx/headless`, recalculates it and paints frames of cells. The window keeps the selection, the headers and the scroll area.
- **Reads.** The panel reads the bytes with a 50 MiB cap and Load anyway. The desktop app's own local daemon has no cap. Load anyway lifts the read cap only.
- **What the grid does.** Sheet tabs (arrow keys, Home and End move between them), click, Shift click and drag selection, arrow keys with Ctrl or Cmd to jump, merged cells, hyperlinks to a URL (http, https and mailto only) or to a cell, and copy as tab-separated text up to 200,000 cells. Resizing a row or column is a preview change and never saved. The grid owns the arrow keys: `[role="grid"]` is one of the arrow-owning controls in `keyboard/focus-scope.ts`, so Ctrl or Cmd with an arrow moves the selection and not the pinned grid cell, and Cmd+Shift+Arrow extends it and does not move pane focus. Enter is the grid's too (`ENTER_OWNING_CONTROL_SELECTOR`).
- **Failures.** Every failure view offers Download. A sheet that fails to open, or whose switch times out, fails alone: the notice "This sheet could not be opened." shows and a worker that timed out restarts on the sheet the reader was on, with the selection and scroll kept.
- **Language.** A language change updates the sheet count in the details row and keeps the same worker.
- **Limits.** The grid is read only and always light. A workbook with no visible sheet shows "This workbook has no visible sheets."

## EPUB (.epub)

`.epub` opens in the EPUB panel (`builtin:epub`). DRM-protected books (LCP and similar) are not previewed.

| Platform      | Result                                                                                                        |
| ------------- | ------------------------------------------------------------------------------------------------------------- |
| Web, Electron | Chapter reader: contents picker, Previous and Next, reading size, links, narration, a password form           |
| iOS, Android  | The same reader inside a WebView page; the file goes over in 512 KiB chunks; audio and video open in a dialog |
| GPUI          | "Save a copy" through the Save dialog                                                                         |

- **Worker.** `epub` is a long-lived worker: one per open book. It bounds the zip (8,192 entries, 50 MiB expanded), opens an encrypted container with the password the user types, and renders one chapter at a time on request through an allowlist renderer. On iOS and Android the same code runs inside the WebView page (`runtime/html.gen.ts`, built by `npm run build:epub-runtime`); the generated file is committed and must be rebuilt in every change to a file it bundles.
- **Reads.** The panel reads the bytes with a 50 MiB cap and Load anyway; Load anyway lifts the read cap only, so a book whose expanded size is over 50 MiB still fails with "The expanded document is too large to preview safely".
- **Deadlines.** One module (`epub-deadlines.ts`) holds every wait of the open path: the engine and worker start (or the WebView `ready`), each chunk, the open, an unlock and a chapter request. Each is 30 seconds and ends in "The preview engine could not be loaded"-style failure (`timeout`) with Try again and Download. A zoom, anchor or title change is not a chapter request and arms nothing. The engine host load itself is dropped after 20 seconds, so Try again starts a fresh load.
- **What renders.** XHTML and SVG chapters, images, CSS (scoped and bounded), tables, MathML, ruby text, audio and video from the book, and media-overlay narration. Remote resources, scripts, event attributes and external stylesheets never load.
- **Links.** A link inside the book moves to its chapter. An outside link opens only on a trusted click, and only for `http`, `https` and `mailto`. Until the frame has registered its click handler it is closed to input and chapter links carry no `href`, so a click sent early cannot navigate it.
- **Floor.** The native page supports iOS 15.1: the media dialog is a plain element (no `<dialog>.showModal()`), the chapter links and media lookup use no `:has()`, and the runtime build adds `Object.hasOwn`, `Array.prototype.at`, `String.prototype.at` and `Array.prototype.toReversed` when missing. The AES zip reader needs `WritableStream`; compatibility data lists it from Safari 14.1, but no iOS 15.1 run has confirmed it yet.
- **Failures.** Every failure view offers Download. A chapter that cannot be shown keeps the toolbar and shows "No preview for this file" with the reason and Download.
- **Limits.** The reading size is 50% to 200%. Text direction of the picker follows the platform's bidi rules. Fixed-layout books scale to fit.

## PDF (.pdf)

`.pdf` opens in the PDF panel (`builtin:pdf`).

| Platform      | Result                                                                                             |
| ------------- | -------------------------------------------------------------------------------------------------- |
| Web, Electron | pdf.js viewer: canvas pages, selectable text layer, links, zoom, Find, page counter, password form |
| iOS           | The platform's PDF frame; a failed file URL shows the failure view with Download                   |
| Android       | "PDF files can't be shown on this device", no Download yet                                         |
| GPUI          | The frame stub, as before                                                                          |

- **Workers.** One pdf.js `Worker` and one `PDFWorker` belong to one viewer mount and are created in its open effect. Cleanup destroys the task (never awaited), then the `PDFWorker`, then terminates the worker. `GlobalWorkerOptions.workerSrc` is never set: after one failed worker pdf.js turns workers off for the whole page. Try again and a new file version both mount a new viewer, so a worker is never asked to open twice. A worker that dies while the user reads shows "The preview engine could not be loaded" with Try again.
- **Legacy build.** The engine folder holds pdf.js's `legacy/build` files, not `build`. The modern build needs built-ins (`Math.sumPrecise`, `Promise.try`, `Map.getOrInsertComputed`) that some Chromium versions lack. The legacy main file installs core-js polyfills into the window when the engine loads, and the legacy worker carries its own. core-js is MIT and the bundles embed only its copyright line, so the folder also carries `LICENSE.core-js`.
- **Reads.** The viewer gets the whole file from the shared bounded read: a 50 MiB cap with Load anyway, lifted on the desktop app's own local daemon. The choice survives a change on disk. The 30 second timer covers only the pdf.js open and restarts after a password; a stalled read has no timer.
- **Limits.** More than 2,000 pages is refused. Find stops at 4 MiB of text.
- **New versions.** The panel mounts the viewer under `bytesKey(bytes)`. The page, offset, zoom and horizontal scroll of the last 50 documents come back when a changed file reloads; the password is asked again.
- **Failures.** Every failure view offers Download. A deleted file shows "The file was deleted." with Try again.
- **Assets.** CMaps, standard fonts and WASM decoders are served from the engine folder. A packaged desktop app serves them through `paseo://app`, where pdf.js loads CMaps on the main thread; no automated test covers that path, so check a PDF that needs a CMap (`cmapPdf()` in `preview/pdf/test-pdfs.ts` writes one) in a packaged build.

## Rich text (.rtf)

`.rtf` opens in the Rich text panel (`builtin:rtf`). On web and Electron the RTF document is its Preview. On iOS, Android and GPUI it is Source only, with no toggle: the document needs a DOM frame.

- **What renders.** Bold, italic, underline, strikethrough, superscript, subscript, footnotes, page breaks, tables as tab-separated lines, and the code pages of t3code's two tables (`\ansicpg`/`\cpg` and `\fcharset`, among them GB18030, Mac Cyrillic and Shift JIS) plus any other `windows-<n>` page. One page shows at a time, with a page bar when there is more than one.
- **What never renders.** Pictures, OLE objects, shapes, headers and footers, and field links (`\fldinst` is dropped, the result text stays). The page HTML goes through DOMPurify into a frame with `sandbox=""` and a CSP of `default-src 'none'`, so nothing in a file runs or loads a URL.
- **Parser.** `openRtf` runs in `workers/rtf.js`.
- **Reads.** The Preview parses the text the text file panel already read for Source. The 8 MiB cap is on that one read, with Load anyway, so for an 8 to 64 MiB file on a remote host Source also waits for Load anyway. The desktop app's own local daemon has no cap. A file past the whole-read limit of [Large text](#large-text) opens in the windowed viewer, not in the Preview.
- **Failures.** Every failure view offers Download. A worker failure shows "The preview engine could not be loaded" with Try again.
- **Limits.** A binary `.rtf` (raw 8-bit text that is not UTF-8, or `\bin` data with NUL bytes in the first 8 KiB) shows "Binary preview unavailable" with Download. A leading UTF-8 BOM is ignored. An invalid UTF-8 byte after the first 8 KiB shows as a replacement character. An empty `.rtf` shows its size as "0 B", where t3code shows "0 bytes".
- **`\bin` data past 8 KiB.** The Preview parses the file as text after a UTF-8 round trip. Raw `\bin` bytes that are not valid UTF-8 change in that trip, so the `\bin` length no longer matches and the file shows as damaged, with Download. Source still works.

## Jupyter notebook (.ipynb)

`.ipynb` opens in the Notebook panel (`builtin:notebook`). On web and Electron the notebook is its Preview. On iOS, Android and GPUI it is Source only, with no toggle.

- **What renders.** Version 4 notebooks with up to 500 cells, 20 cells at a time with a Show more button. Markdown cells, code cells with syntax highlighting, and the saved outputs: stream text, plain text, images (PNG, JPEG, GIF, WebP within a pixel limit) and HTML. Terminal controls in saved text (cursor moves, line erase, carriage return redraws, title sequences) are applied or hidden, so a progress line shows its final text. Code is never run.
- **What never renders.** Output scripts, event attributes, forms and remote loads. HTML outputs go through DOMPurify into a frame with `sandbox="allow-same-origin"` and a CSP that allows no script and no network. A Markdown cell uses the Markdown renderer with `destinations="none"`: links show their text, images show their alt text, and nothing is fetched. Image outputs accept only `data:` PNG, JPEG, GIF and WebP sources.
- **Parser.** `openNotebook` runs in `workers/notebook.js`. A notebook of another version, a cell over the size limit or a cell with too many outputs shows its own failure message.
- **Reads.** The Preview parses the text the text file panel already read for Source. The 8 MiB cap is on that one read, with Load anyway, so for an 8 to 50 MiB file on a remote host Source also waits for Load anyway. The desktop app's own local daemon has no cap.
- **Failures.** Every failure view offers Download. A worker failure shows "The preview engine could not be loaded" with Try again.
- **Limits.** Julia cells carry the Julia label but no highlighting, because the highlighter has no Julia grammar. Every HTML output in the viewport has a frame, with no limit. Outputs within 160 px of the viewport are preloaded only while fewer than 16 frames are mounted. An output that leaves both areas unmounts its frame and keeps its measured height.

## CSV and TSV

`.csv` and `.tsv` open in the Table panel (`builtin:table`), with the table as its Preview on every platform. A line target such as `data.csv:40` opens Source.

- **Delimiter.** The extension picks comma or tab. For a `.csv`, the parser reads the first records outside quotes and switches to semicolons when the header and records say so. The same detector runs in the window and in the worker.
- **Web and Electron.** The window paints the first 16 KiB at once, then `workers/large-text.js` indexes the whole text and serves pages of 32 rows to a virtual table (sticky header, row numbers, up to 1,024 columns). Select all plus Copy copies the whole file. Each open table keeps its index worker and the file text in memory until its tab unmounts. The worker speaks its own streaming `postMessage` protocol and does not use `serveWorker`, because it sends meta and page updates that nobody requested while it indexes.
- **iOS, Android, GPUI.** A bounded table of the first 100 rows and 30 columns, with a notice when it is cut. Source shows the rest.
- **Reads.** The table reads nothing itself. It shows the text the text file panel already read for Source, so the size limits are the Source limits (see [Large text](#large-text)). On web and Electron a CSV past 64 MiB opens in the windowed viewer, which keeps the table and the Preview | Source toggle and reads by range.
- **Encoding.** A CP949 or GBK `.csv` is shown as decoded, read-only text (see [Large text](#large-text)).
- **Plugins.** A plugin panel that claims `csv` or `tsv` is no longer the default when the user has no saved association. Table is, and "Open with" still offers the plugin.
- **Failures.** A record over 1 MiB, a NUL byte after the daemon's 8 KiB sniff, more than 5 million records, or a worker that does not load each show their failure with Try again.

## Archive (.zip, .jar, .tar, .gz, .tgz, .dmg)

Archives open in the Archive panel (`builtin:archive`): a table of the entries with name, size and modified date, folder navigation, and one entry at a time shown below it. An entry shows as an image, or as source text for anything else that decodes as text, never rendered (HTML, Markdown, Mermaid, notebooks and RTF all show as source). An entry that is neither shows "This file cannot be previewed". A macOS disk image (`.dmg`) opens here as a list of its files, titled with the volume name.

- **Web and Electron.** `workers/archive.js` reads the archive in memory and sends one entry at a time. ZIP and JAR go through the shared bounded ZIP reader (zip.js for password-protected ZIP, with a password form), TAR through `archive/tar.ts` (ustar, GNU long names, PAX, base-256 sizes), and `.gz` and `.tgz` through the browser's `DecompressionStream`. A `.gz` is opened as a TAR when its content is one, so a renamed `.tar.gz` still lists. The worker speaks its own `postMessage` protocol with a password retry and does not use `serveWorker`. A `.dmg` goes through `archive/disk-image.ts`, ported from t3code: UDIF images with zlib, ADC, raw, zero and free chunks and an HFS+ or HFSX volume. A file in the image is read only when you open it, and the replies keep the order of the requests. An APFS, encrypted or LZFSE image shows its own failure text.
- **iOS, Android, GPUI.** ZIP only, parsed on the JS thread with the same bounds, shown as a folder tree with a filter. Other archives show "This archive opens in another app on this device" with Download; GPUI shows "Save a copy" instead. A `.dmg` shows "Open in another app" (GPUI: "Save a copy") and makes no preview read.
- **Names are text.** Nothing is written to disk. A `..` or leading `/` in an entry name is shown as a folder name (a `..` folder can only come from a TAR) and never resolved against a path. A volume name, a file name and a symlink target in a disk image are text too.
- **Bounds.** The archive is read up to 50 MiB, with Load anyway (the desktop app's own local daemon has no cap). A decoded entry is capped at 10 MiB, an archive lists at most 2,048 entries, a path is at most 1,024 characters, a PAX header block at most 64 KiB, and a `.gz` may expand at most 200 times its size. Text entries show the first 1 MiB with a notice. A disk image lists at most 100,000 entries, a catalog of at most 128 MB, and a folder path of at most 4,096 characters (a longer one is left out). Its compressed ranges must lie inside the file and may not overlap, one listing or one file read inflates at most 512 MiB of chunk data, and the record offsets of the catalog must rise inside each node.
- **Failures.** Every failure view offers Download. A failure of the whole archive (unreadable, damaged, too large to expand) also offers Try again, which reads the file again. A failure of one entry shows under that entry's name without Try again: Back to archive clears it and keeps the folder.

## Font (.ttf, .otf, .woff, .woff2)

Font files open in the Font panel (`builtin:font`). The daemon reports them as binary before it samples their bytes, so a font that the daemon reads as text opens in Source.

- **Web and Electron.** The panel reads the whole file, checks it with the browser's font sanitizer (`new FontFace(...).load()`), then shows a specimen of the sample sentence at five sizes. The specimen is a `sandbox=""` frame whose CSP allows only inline styles and `data:` fonts, so nothing in a file runs or loads a URL. See [SECURITY.md](../SECURITY.md#font-file-preview).
- **iOS, Android, GPUI.** No `FontFace` and no frame. The panel shows "TTF files can't be shown on this device" (with the file's extension) with Download and reads no bytes.
- **Reads.** A 10 MiB cap with Load anyway. The desktop app's own local daemon has no cap.
- **Failures.** Every failure view offers Download. A font the sanitizer refuses shows "The font is damaged or unsupported", without Try again, because the same bytes give the same result. A check that takes over 30 seconds shows the timeout failure with Try again.
- **Hidden tabs.** Each new specimen gets a new frame. Chromium can leave a reused frame blank when a hidden tab gets a new `srcDoc` in the same render that shows it.

## Mermaid (.mmd, .mermaid)

`.mmd` and `.mermaid` open in the Mermaid panel (`builtin:mermaid`). On web and Electron the diagram is its Preview, drawn by the same sandboxed Mermaid frame as chat diagrams, with zoom, pan and fullscreen. On iOS, Android and GPUI it is Source only, as in t3code's mobile app.

- **Refused files.** Mermaid lays out DOM before it sanitises its SVG, so the Preview refuses a file before layout when it holds config directives, front matter, any tag, resource URLs or URL schemes, or node metadata (`@{`). The refusal says to open Source.
- **Limits.** The Preview renders only the first 1 MiB of the text, the read limit of t3code's preview, with a notice that names the file size. Source keeps the whole text. Past 50,000 characters the Preview shows "This diagram is too long to render": Mermaid swaps a longer source for a placeholder diagram and reports success.
- **Reads.** The Preview reads nothing itself, so the size limits are the Source limits.
- **Failures.** Every failure view (refused, too long, render failure) offers Download. A render failure also offers Try again.

## Images (.bmp .heic .heif .avif .tif .tiff .ico .jfif)

These eight extensions open in the Image panel (`builtin:image-by-extension`), the same zoomable viewer as `.png .jpg .jpeg .gif .webp .svg` (`builtin:image`). The new entry has no file kind, because a daemon from before these formats were in its image table reports them as binary. The panel picks its decoder by extension and never by the daemon's type.

| Platform                | bmp, avif, ico, jfif | heic, heif                              | tif, tiff                               |
| ----------------------- | -------------------- | --------------------------------------- | --------------------------------------- |
| Web (Chromium, Firefox) | Browser draws        | Worker decodes to PNG                   | Worker decodes to PNG                   |
| Web (Safari)            | Browser draws        | Browser draws                           | Browser draws                           |
| Electron                | Browser draws        | Worker decodes to PNG                   | Worker decodes to PNG                   |
| iOS, Android, GPUI      | `expo-image` draws   | `expo-image` draws, if the platform can | `expo-image` draws, if the platform can |

- **Browser first.** On web and Electron the panel reads the bytes, shows them through a `blob:` URL, and starts the worker only when that image fails to load. `workers/image-decode.js` validates the file (metadata, dimensions, strips, a 32 megapixel and 16,384 pixel limit) before it decodes, then returns a PNG. A new worker starts for each decode and closes after it.
- **Reads.** HEIC, HEIF, TIF and TIFF have a 50 MiB read cap with Load anyway; the desktop app's own local daemon has no cap. The other formats and every format on iOS, Android and GPUI have no cap: the platform draws the file from its URL.
- **Failures.** Every failure view offers Download. A file that does not draw shows "Unable to load image", and the PNG panel shows it too (before, it stayed blank). A decode failure shows its own text, or "The preview engine could not be loaded" when the worker or the decoder file does not load, with Try again.
- **HEIC decoder.** `heic-to` is LGPL-3.0 and ships as a separate file, `heic-to/heic-to.js`, copied from the package without a change. The worker imports it by URL at run time, so a user can replace it with another build that exports `heicTo` and `isHeic`. The daemon web UI build writes `.br` and `.gz` copies of it and the daemon serves the folder as immutable, so the replacement steps in `NOTICE` also delete those copies and clear the browser cache; keep them in step with the build. `NOTICE`, `LICENSE` and `COPYING.GPL-3.0` sit next to it (the sources are `preview/NOTICE.heic-to` and `preview/LICENSE.gpl-3.0`). HEIC uses the HEVC codec, which has patent holders; the project accepts that risk and says so in `NOTICE`. The app has no licence page.
- **Limits.** An Android TIFF, and any format the platform cannot draw, shows the failure view. An older daemon reports a file with only ASCII bytes as text; it opens in this panel and shows the failure view, because it is not an image.

## Audio (.mp3 .wav .ogg .oga .flac .aac .m4a .opus .aiff .weba)

These ten extensions open in the Audio panel (`builtin:audio`). The panel's file kind is binary because the daemon reports these formats as binary before it samples their bytes.

| Platform      | Result                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------- |
| Web, Electron | The browser's `<audio controls preload="metadata">` player                                  |
| iOS, Android  | An `expo-audio` player with Play or Pause, back 15 s, forward 15 s and a `m:ss / m:ss` time |
| GPUI          | "This audio format can't be played here" with Download, because GPUI has no audio backend   |

- **Reads.** The panel asks for a URL of the file with no size cap. A new version of the file replaces the URL. On web and Electron the player copies the bytes into its own object URL, and a new version loads only once playback pauses, so a change on disk never cuts off what the user hears.
- **Can it play.** On web and Electron the panel checks `canPlayType` before it loads anything: first the MIME type the file declares when it starts with `audio/`, then the MIME type of the extension. Chromium has no AIFF demuxer, so a `.aiff` file shows the unsupported view there. iOS and Android try every file, because the native player reports decode errors.
- **Native player.** Back and forward move 15 seconds (`SEEK_SECONDS`) and stop at the start and the end. Play after the end starts again from 0:00. The audio mode is left as it is, because a mode change can break an active dictation.
- **Pausing.** A hidden file tab stays mounted and pauses; it stays paused until the user presses play on the visible tab. On web a play that starts while the tab is hidden, such as from the browser's media controls, is paused at once. On iOS and Android an app that leaves the foreground also pauses, and a play that waits on a seek is dropped.
- **Failures.** Every failure view offers Download. "This audio format can't be played here" has no Try again. "Unable to load audio" and a read failure offer Try again, which reads the file again and makes a new URL. A host that sent no bytes shows its own text that tells the user to update the host. On iOS and Android a file that is not loaded after 15 seconds (`AUDIO_FILE_LOAD_TIMEOUT_MS`) counts as failed, because Android does not report a decode error; a player state of error or failed counts at once.

## Video (.avi .m4v .mkv .mov .mp4 .ogv .webm)

These seven extensions open in the Video panel (`builtin:video`). The panel's file kind is binary because the daemon reports these formats as binary, whatever their bytes.

| Platform      | Result                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------ |
| Web, Electron | The browser's `<video controls playsInline preload="metadata">` player                           |
| iOS, Android  | An `expo-video` player with the native controls, no Picture in Picture and no play in background |
| GPUI          | "Video preview is not available in the GPUI build yet." This text is not translated              |

- **Reads.** The whole file is read before playback, and the panel sets no size cap: the upstream preview this ports has no read cap for media. On web and Electron the player copies the bytes into its own object URL, and a new version of the file loads once playback pauses.
- **Can it play.** There is no check before the load. The platform player tries the file, and when it fails the panel shows "This video can't be played on this device". Whether a codec plays depends on the browser or the device, not on the extension.
- **First frame.** On web and Electron, when the metadata loads, the player seeks to 0 so that WebKit draws the first frame under `preload="metadata"`. It skips the seek when the video autoplays, has played, is seeking, already has frame data, or the URL has a `t` fragment.
- **Pausing.** A hidden file tab pauses, and so does an inactive app. A backgrounded app pauses unless the video is fullscreen, because Android reports its fullscreen activity as background; on web the app counts as backgrounded while `document.hidden`. Playback that starts while one of these holds is stopped, except in fullscreen. Nothing resumes by itself.
- **Failures.** Every failure view offers Download and Try again, which reads the file again and makes a new URL. A read failure shows "Failed to load the file", or the host's own text that tells the user to update the host when it sent no bytes.

## SQLite (.sqlite, .sqlite3, .db)

`.sqlite`, `.sqlite3` and a `.db` file the daemon reports as SQLite open in the SQLite panel (`builtin:sqlite`). The panel is read-only.

| Platform      | Result                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------- |
| Web, Electron | Table picker, 50 rows per page with Previous and Next, a status line and a read-only notice |
| iOS, Android  | "Open in another app" through the share sheet                                               |
| GPUI          | "Save a copy" through the Save dialog                                                       |

- **`.db` files.** Berkeley DB, DNS zones and other formats use `.db`, so the name alone decides nothing. The daemon types a `.db` file as SQLite only when its bytes start with `SQLite format 3\0`, and the resolver asks that type through the catalog entry's `accepts` check. Any other binary `.db` shows "Binary preview unavailable" with Download, and a text `.db` opens in Source. A daemon built before that check reports a real `.db` as plain binary, so it gets the generic view until the host is updated. `.sqlite` and `.sqlite3` open on every daemon.
- **Worker.** `workers/sqlite.js` is a classic script, not a module: sql.js is a UMD file that defines its global only in a classic scope, so the worker calls `importScripts` on the shipped `sqljs/sql-wasm.js` and bundles none of it. `startWorker` takes `type: "classic"` for it. The database opens with `query_only` on and `trusted_schema` off.
- **Limits.** At most 100 tables (more fail with "Database previews are limited to 100 tables."), 50 columns, and 1,024 characters per cell. Table and column names are cut at 1,024 characters for display only. Blobs show as `[blob: N bytes]`. Virtual tables and `sqlite_` tables are not listed.
- **Reads.** A 50 MiB cap with Load anyway. The desktop app's own local daemon has no cap. A change on disk reopens the worker with the new bytes and keeps the table and page while both still exist.
- **Not shown.** Data that sits in a WAL file and is not yet checkpointed, because sql.js reads the main file only. After Load anyway, or on the desktop's own daemon, a database of several GiB can fail in the worker (sql.js memory stops at 2 GiB) or exhaust the window's memory.
- **Failures.** Every failure view offers Download. A file sql.js rejects shows the library's message, cut at 1,024 characters, with Try again.

## Large text

Plain text files (`.txt`, `.log`, `.csv` and any file the daemon marks as text) open whole in the read-only or editable Source view while they stay under the whole-read limit of the platform. Past it they take another route, so a log of hundreds of MB opens without a freeze.

| Platform                                | Whole-read limit | Past the limit                       |
| --------------------------------------- | ---------------- | ------------------------------------ |
| Web, Electron                           | 64 MiB           | Windowed viewer, up to 256 MiB       |
| iOS, Android, host with `fileReadRange` | 8 MiB            | First MiB with a notice and Download |
| iOS, Android, older host                | 10 MiB           | Update-host text with Download       |
| GPUI                                    | 50 MiB           | First MiB with a notice and Download |

- **Windowed viewer.** `large-text-viewer.web.tsx` reads the file with `fs.file.read_range` (a 16 KiB range first so the first screen paints, then ranges of up to 4 MiB pinned to the revision it first read) and feeds `workers/large-text.js`, which indexes the lines and serves them to a virtual list. A text-only file shows the list. A CSV or TSV shows the table, with the Preview | Source toggle. Select all plus Copy copies the whole file through the worker; when the browser refuses an async clipboard write, the first Copy prepares the text, shows "File ready to copy. Press Copy again." and the second Copy writes it. The viewer holds the file text in memory until its tab unmounts.
- **256 MiB cap.** A file over 256 MiB shows "This file is too large to preview" with Load anyway and Download, and nothing is read until the user asks. The desktop app's own local daemon has no cap. A file past the cap that grows while it streams stops at the same cap and shows the same view.
- **Old hosts.** A host without `server_info.features.fileReadRange` cannot serve ranges. A file past the whole-read limit shows "Update the host to preview text files larger than 64.0 MB." (the size follows the platform limit) with Download. `fileReadRange` first shipped in v0.21.0; the gate is tagged `COMPAT(fileReadRange)` in `source/panel.tsx`.
- **Native first MiB.** iOS, Android and GPUI have no worker. Past the whole-read limit they read the first 1 MiB with one range, decode it and show it with a notice that names the file size and a Download button. The text follows changes to the file.
- **Legacy encodings.** The daemon marks a text file that is not UTF-8 as binary (`application/octet-stream`). The panel resolver maps that label back to text for a file with a text name (`file-panels/choice/legacy-text.ts`), and the text panel decodes it as GBK or CP949 read-only text: no editing, no Try again, because a second read gives the same result. iOS, Android and GPUI get GBK and CP949 decoding from a `TextDecoder` polyfill (`src/polyfills/text-decoder.ts`) over `@exodus/bytes`; UTF-8 keeps the platform decoder.
- **Changes while it loads.** A file that changes while the viewer reads it restarts the read twice, then fails with "The file changed while it loaded" and Try again. A failed load stays failed until Try again; a later change on disk does not start a new read by itself.
- **Failures.** Every failure view offers Download. A file that is not text shows "Binary preview unavailable".
