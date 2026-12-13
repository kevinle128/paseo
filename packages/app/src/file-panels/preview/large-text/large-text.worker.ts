/*! Ported from t3code (MIT), apps/web/src/components/files/largeText.worker.ts @ 5769aab5. See ../LICENSE.t3code */
/* oxlint-disable complexity, max-depth -- Ported byte scanner. One pass over the bytes tracks BOM, quotes, delimiters and line ends together. */
import {
  createCsvPreviewDetector,
  parseDelimitedPreview,
  type ParsedDelimiter,
} from "../delimited/delimited";
import { createLegacyTextEncodingDetector, type LegacyTextEncoding } from "../legacy-text-encoding";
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
// Row and field boundary bytes (\n, \r, \t, ",", ";", '"') never occur inside a GB18030 or CP949
// character (trail bytes are 0x30-0x39 or 0x40-0xFE), so each page decodes alone.
let encoding: "utf-8" | LegacyTextEncoding = "utf-8";
// Sent or asked for so far; they are sent again when more bytes change the encoding.
const wantedPages = new Set<number>();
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
async function read(start: number, end: number, as = encoding) {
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
    return new TextDecoder(as, { fatal: true, ignoreBOM: start > 0 }).decode(bytes);
  } catch {
    throw new PreviewError("textNotUtf8");
  }
}
async function page(index: number) {
  const start = index * PREVIEW_PAGE_ROWS;
  const end = Math.min(entries - 1, start + PREVIEW_PAGE_ROWS);
  if (start >= end) return;
  wantedPages.add(index);
  const as = encoding;
  const text = await read(at(start), at(end), as);
  if (as !== encoding) return page(index);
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
type Bytes = Uint8Array<ArrayBuffer>;
// The window reads the file by range and pushes each range as a `chunk`. The stream asks for one
// range at a time, so the window never reads ahead of the worker.
let feed: {
  controller: ReadableStreamDefaultController<Bytes>;
  delivered: (() => void) | null;
} | null = null;
function incoming(): ReadableStream<Bytes> {
  return new ReadableStream<Bytes>({
    start(controller) {
      feed = { controller, delivered: null };
    },
    pull() {
      reply({ type: "pull" });
      return new Promise<void>((resolve) => {
        if (feed) feed.delivered = resolve;
      });
    },
  });
}
/**
 * Hands one message of the window to the stream and releases the pending `pull`. The window can
 * answer a `pull` that was sent before the stream failed or ended; enqueueing on a closed stream
 * throws a TypeError whose text would replace the real failure, so such a message is dropped.
 */
function deliver(action: (controller: ReadableStreamDefaultController<Bytes>) => void) {
  if (!feed) return;
  const { controller, delivered } = feed;
  feed.delivered = null;
  action(controller);
  delivered?.();
}
async function open(input: Extract<TextPreviewRequest, { type: "open" }>) {
  delimiter = input.delimiter;
  const limit = input.allowLargeFile ? Infinity : LARGE_TEXT_MAX_BYTES;
  if (input.sizeBytes !== undefined && input.sizeBytes > limit) {
    throw new PreviewError("documentTooLarge", { sizeBytes: input.sizeBytes });
  }
  const empty = input.sizeBytes === 0 || (input.text === undefined && !input.stream);
  let body: ReadableStream<Bytes>;
  if (empty) body = new Response(new Blob([])).body!;
  else if (input.text !== undefined) body = new Response(new Blob([input.text])).body!;
  else body = incoming();
  const total = input.stream ? input.sizeBytes : undefined;
  const reader = body.getReader();
  let state = 0;
  let fieldStart = true;
  let cr = false;
  let rowColumns = 1;
  let first = false;
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  let legacy: ReturnType<typeof createLegacyTextEncodingDetector> | undefined;
  const checkEncoding = async (value?: Uint8Array) => {
    if (legacy) {
      if (value) legacy.push(value);
    } else {
      try {
        utf8.decode(value, { stream: value !== undefined });
        return;
      } catch {
        legacy = createLegacyTextEncodingDetector();
        for (const chunk of chunks) legacy.push(new Uint8Array(await chunk.blob.arrayBuffer()));
      }
    }
    const next = legacy.encoding();
    if (next === encoding) return;
    encoding = next;
    for (const index of wantedPages) await page(index);
  };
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
          detected = detector.push(decoder.decode()) ?? detector.finish(!input.truncated);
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
      if (size + value.length > limit) {
        throw new PreviewError("documentTooLarge", { sizeBytes: input.sizeBytes });
      }
      chunks.push({ start: size, blob: new Blob([value]) });
      await checkEncoding(value);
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
    await checkEncoding();
    if (total !== undefined && size !== total) throw new PreviewError("textFileChanged");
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
    feed = null;
    await reader.cancel();
  }
}
self.addEventListener("message", (event: MessageEvent<TextPreviewRequest>) => {
  const input = event.data;
  if (input.type === "chunk") {
    deliver((controller) => controller.enqueue(new Uint8Array(input.bytes)));
    return;
  }
  if (input.type === "end") {
    deliver((controller) => controller.close());
    feed = null;
    return;
  }
  let work: Promise<void>;
  if (input.type === "open") work = open(input);
  else if (input.type === "page") work = page(input.index);
  else if (complete) work = read(0, size).then((text) => reply({ type: "copy", text }));
  else work = Promise.reject(new PreviewError("textCopyBeforeLoaded"));
  void work.catch((cause: unknown) =>
    reply({
      type: "error",
      operation: input.type,
      ...previewFailure(cause, "readFailed"),
    }),
  );
});
