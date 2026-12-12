# File previews

Built-in file panels that render a file in the app instead of showing its text. One section per format. The shared parts (kinds, caps, failure codes, worker calls) live in `packages/app/src/file-panels/preview/`; read the code for those.

## Word (.docx)

|           |                                                                                                                                                                                        |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Panel     | `builtin:docx`, defined once in `preview/docx/definition.ts`                                                                                                                           |
| Extension | `.docx` only. `.docm`, `.dotx` and `.doc` are not previewed.                                                                                                                           |
| Engine    | `@betteroffice/docx` 0.6.1, run in a module worker                                                                                                                                     |
| Workers   | `office-prepare` bounds the archive and opens an encrypted container. `word-document` lays out and paints pages. Both are esbuild bundles built by `scripts/copy-preview-engines.mjs`. |
| Cap       | 50 MiB. Past it the panel offers Load anyway. The Electron app's own daemon has no cap.                                                                                                |

| Platform      | Result                                                                            |
| ------------- | --------------------------------------------------------------------------------- |
| Web, Electron | Page viewer with a selectable text layer, links, a page count and a password form |
| iOS, Android  | "Open in another app" through the share sheet                                     |
| GPUI          | "Save a copy" through the Save dialog                                             |

Things the code cannot tell you:

- The two workers import the engine files by relative URL (`../docx/...`) and do not bundle them. The engine finds its WASM with `new URL(..., import.meta.url)`, so a bundled copy would break that URL and load a second font package. `workerEngineImports` in the copy script maps each engine import to its copied file.
- A worker bundle carries the licence of every package it bundles under `workers/licenses/<pkg>/`. The build fails when a bundled package has no entry, so a new dependency of a worker needs a line in its `licensePackages` list. The `jszip` browser build inlines `lie`, `immediate`, `setimmediate`, `readable-stream` and `pako`, so those are listed too. `saxes` ships no licence file; its text is `preview/LICENSE.saxes`. Each worker entry carries a `/*! ... */` notice that survives minification and points at `LICENSE.t3code` or `LICENSE.opencode` in the version folder.
- `@zip.js/zip.js` runs with a patch (`patches/@zip.js+zip.js+2.25.0.patch`, applied by `scripts/postinstall-patches.mjs`). It refuses to import a codec from a URL, so a worker never loads code the app did not bundle, and it makes `entry.arrayBuffer` return the read promise directly.
- The shell prepares one byte array per mount. The panel mounts it under `bytesKey(bytes)`, so a new file version never shows the error, password prompt or pages of the old one.
- Load anyway lifts the 50 MiB read cap only. A document whose expanded size is over 50 MiB still fails with "expanded document too large", the same limit t3code applies.
- Try again raises an `attempt` count. Every worker URL goes through `previewEngineUrl(url, attempt)`, so a retry never reuses a cached error response.
- Known engine limit: a paragraph that mixes Hangul and Chinese shows boxes for the Chinese glyphs, because the font fallback picks only the Korean face.
