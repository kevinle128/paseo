/*! Ported from t3code (MIT), apps/web/src/components/files/largeText.worker.ts @ 5769aab5. See ../LICENSE.t3code */
/* oxlint-disable complexity, max-depth -- Ported byte scanner. One pass over the bytes tracks BOM, quotes, delimiters and line ends together. */
import {
  createCsvPreviewDetector,
  parseDelimitedPreview,
  type ParsedDelimiter,
} from "../delimited/delimited";
import { LARGE_TEXT_MAX_BYTES } from "../limits";
import { PreviewError, previewFailure } from "../preview-failure";
import {
  LARGE_TEXT_MAX_COLUMNS,
  LARGE_TEXT_MAX_ROWS,
  PREVIEW_PAGE_ROWS,
  type TextPreviewRequest,
  type TextPreviewResult,
} from "./protocol";

const chunks: { start: number; blob: Blob }[] = [];
const offsets: Float64Array[] = [new Float64Array(65536)];
let entries = 1;
let size = 0;
let delimiter: ParsedDelimiter | null = null;
let complete = false;
let columns = 1;
const MAX_RECORD_BYTES = 1024 * 1024;
function reply(value: TextPreviewResult) {
  self.postMessage(value, { transfer: [] });
}
function meta() {
  reply({
    type: "meta",
    count: entries - 1,
    columns: Math.min(LARGE_TEXT_MAX_COLUMNS, columns),
    columnsTruncated: columns > LARGE_TEXT_MAX_COLUMNS,
    complete,
    sizeBytes: size,
  });
}
function at(index: number) {
  return offsets[index >>> 16]![index & 65535]!;
}
function set(index: number, value: number) {
  offsets[index >>> 16] ??= new Float64Array(65536);
  offsets[index >>> 16]![index & 65535] = value;
}
async function read(start: number, end: number) {
  let low = 0;
  let high = chunks.length;
  while (low + 1 < high) {
    const mid = (low + high) >>> 1;
    if (chunks[mid]!.start <= start) low = mid;
    else high = mid;
  }
  const parts: Blob[] = [];
  for (let i = low; i < chunks.length; i++) {
    const part = chunks[i]!;
    if (part.start >= end) break;
    parts.push(part.blob.slice(Math.max(0, start - part.start), end - part.start));
  }
  const bytes = await new Blob(parts).arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: start > 0 }).decode(bytes);
  } catch {
    throw new PreviewError("readFailed");
  }
}
async function page(index: number) {
  const start = index * PREVIEW_PAGE_ROWS;
  const end = Math.min(entries - 1, start + PREVIEW_PAGE_ROWS);
  if (start >= end) return;
  const text = await read(at(start), at(end));
  const rows = delimiter
    ? parseDelimitedPreview(text, delimiter, {
        maxRows: PREVIEW_PAGE_ROWS,
        maxColumns: LARGE_TEXT_MAX_COLUMNS,
        maxCellLength: MAX_RECORD_BYTES,
        detectCsv: false,
        stripBom: false,
      }).rows
    : text
        .replace(/\r?\n$|\r$/, "")
        .split(/\r\n|\n|\r/)
        .map((line) => [line]);
  reply({ type: "page", index, rows });
}
async function open(input: Extract<TextPreviewRequest, { type: "open" }>) {
  delimiter = input.delimiter;
  const limit = LARGE_TEXT_MAX_BYTES;
  const reader = new Response(new Blob([input.text])).body!.getReader();
  let state = 0;
  let fieldStart = true;
  let cr = false;
  let rowColumns = 1;
  let first = false;
  let bom = 0;
  try {
    let prefix: Uint8Array<ArrayBuffer> | undefined;
    if (delimiter === ",") {
      const parts: Uint8Array<ArrayBuffer>[] = [];
      const detector = createCsvPreviewDetector({ stripBom: false });
      const decoder = new TextDecoder();
      let length = 0;
      let detected: "," | ";" | undefined;
      while (length <= 1024 * 1024 && detected === undefined) {
        const next = await reader.read();
        if (next.done) {
          detected = detector.push(decoder.decode()) ?? detector.finish(true);
          break;
        }
        parts.push(next.value);
        length += next.value.length;
        detected = detector.push(decoder.decode(next.value, { stream: true }));
      }
      prefix = new Uint8Array(await new Blob(parts).arrayBuffer());
      delimiter = detected ?? detector.finish(false);
    }
    while (true) {
      const { value, done } = prefix ? { value: prefix, done: false } : await reader.read();
      prefix = undefined;
      if (done) break;
      if (size + value.length > limit) throw new PreviewError("documentTooLarge");
      chunks.push({ start: size, blob: new Blob([value]) });
      for (let i = 0; i < value.length; i++) {
        const byte = value[i]!;
        const pos = size + i;
        if (pos === bom && byte === [239, 187, 191][pos]) {
          bom++;
          continue;
        }
        // EF or EF BB without the rest of the UTF-8 BOM is the start of the first field's text.
        if (bom > 0 && bom < 3) {
          bom = 3;
          fieldStart = false;
        }
        if (byte === 0) throw new PreviewError("textBinary");
        if (pos - at(entries - 1) > MAX_RECORD_BYTES) throw new PreviewError("textLineTooLong");
        if (cr) {
          cr = false;
          if (byte === 10) {
            set(entries - 1, pos + 1);
            continue;
          }
        }
        if (delimiter) {
          if (state === 1) {
            if (byte === 34) state = 2;
            continue;
          }
          if (state === 2) {
            if (byte === 34) {
              state = 1;
              continue;
            }
            state = 0;
          }
          if (byte === 34 && fieldStart) {
            state = 1;
            fieldStart = false;
            continue;
          }
          if (byte === delimiter.charCodeAt(0)) {
            rowColumns++;
            fieldStart = true;
            continue;
          }
        }
        if (byte === 10 || byte === 13) {
          if (delimiter && entries === 1 && fieldStart && rowColumns === 1) {
            // Move the table's start offset while retaining the original bytes for Copy.
            set(0, pos + 1);
          } else {
            if (entries > LARGE_TEXT_MAX_ROWS) throw new PreviewError("textTooManyRows");
            set(entries++, pos + 1);
            columns = Math.max(columns, rowColumns);
          }
          rowColumns = 1;
          fieldStart = true;
          cr = byte === 13;
        } else fieldStart = false;
      }
      size += value.length;
      if (!first && entries > 1) {
        meta();
        await page(0);
        first = true;
      }
    }
    if (size > at(entries - 1)) {
      if (size - at(entries - 1) > MAX_RECORD_BYTES) throw new PreviewError("textLineTooLong");
      if (entries > LARGE_TEXT_MAX_ROWS) throw new PreviewError("textTooManyRows");
      set(entries++, size);
      columns = Math.max(columns, rowColumns);
    }
    complete = true;
    meta();
    await page(0);
  } finally {
    await reader.cancel();
  }
}
self.addEventListener("message", (event: MessageEvent<TextPreviewRequest>) => {
  const input = event.data;
  void (input.type === "open" ? open(input) : page(input.index)).catch((cause: unknown) =>
    reply({
      type: "error",
      operation: input.type,
      ...previewFailure(cause, "readFailed"),
    }),
  );
});
