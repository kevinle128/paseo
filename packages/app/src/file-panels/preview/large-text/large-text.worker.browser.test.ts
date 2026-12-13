// Ported from t3code (MIT), apps/web/src/components/files/largeText.worker.test.ts @ 5769aab5. See ../LICENSE.t3code
import { afterEach, describe, expect, test } from "vitest";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import { parseDelimitedPreview, type PreviewDelimiter } from "../delimited/delimited";
import { LARGE_TEXT_MAX_BYTES } from "../limits";
import { PREVIEW_PAGE_ROWS, type TextPreviewRequest, type TextPreviewResult } from "./protocol";

let workers: Worker[] = [];

afterEach(() => {
  for (const worker of workers) worker.terminate();
  workers = [];
});

type OpenRequest = Extract<TextPreviewRequest, { type: "open" }>;

/** The built worker and the replies it has sent so far. */
async function connect() {
  const engines = await ensurePreviewEngines();
  const started = new Worker(engines.urls.largeTextWorker, { type: "module" });
  workers.push(started);
  const messages: TextPreviewResult[] = [];
  // Uncaught exceptions of the worker script; the window would show them as a dead engine.
  const crashes: string[] = [];
  started.addEventListener("error", (event) => {
    event.preventDefault();
    crashes.push(event.message);
  });
  const waiting = new Set<() => void>();
  started.addEventListener("message", (event: MessageEvent<TextPreviewResult>) => {
    messages.push(event.data);
    // A check removes itself once it settles; deleting from a Set during iteration is safe.
    for (const check of waiting) check();
  });
  const until = <T>(find: () => T | undefined, failOnError = true) =>
    new Promise<T>((resolve, reject) => {
      const check = () => {
        const error = messages.find((message) => message.type === "error");
        if (error && failOnError) {
          waiting.delete(check);
          reject(new Error(`The worker failed: ${error.message}`));
          return;
        }
        const found = find();
        if (found !== undefined) {
          waiting.delete(check);
          resolve(found);
        }
      };
      waiting.add(check);
      check();
    });
  const send = (request: TextPreviewRequest, transfer: Transferable[] = []) => {
    // A Worker has no target origin.
    // oxlint-disable-next-line unicorn/require-post-message-target-origin
    started.postMessage(request, transfer);
  };
  const count = (type: TextPreviewResult["type"]) =>
    messages.filter((message) => message.type === type).length;
  const errors = () => messages.flatMap((message) => (message.type === "error" ? [message] : []));
  const errorsFor = (operation: TextPreviewRequest["type"]) =>
    errors().filter((error) => error.operation === operation);
  const pageRows = (index: number, from = 0) =>
    until(() => {
      for (const message of messages.slice(from)) {
        if (message.type === "page" && message.index === index) return message.rows;
      }
      return undefined;
    });
  const indexed = () =>
    until(() =>
      messages.some((message) => message.type === "meta" && message.complete) ? true : undefined,
    );
  return {
    worker: started,
    messages,
    crashes,
    until,
    send,
    count,
    errors,
    errorsFor,
    pageRows,
    indexed,
    async page(index: number) {
      const before = messages.length;
      send({ type: "page", index });
      return pageRows(index, before);
    },
    async copy() {
      const before = messages.length;
      send({ type: "copy" });
      return until(() => {
        for (const message of messages.slice(before)) {
          if (message.type === "copy") return message.text;
        }
        return undefined;
      });
    },
  };
}

/** Opens the built worker on the text and resolves once its index is complete and page 0 arrived. */
async function openWorker(text: string, delimiter: PreviewDelimiter | null) {
  const opened = await connect();
  opened.send({ type: "open", text, delimiter });
  await opened.indexed();
  await opened.pageRows(0);
  return opened;
}

/**
 * Opens a stream and answers each `pull` with the next part, then `end`, as the window does.
 * Resolves once the index is complete and page 0 arrived.
 */
async function openStream(
  parts: Uint8Array[],
  input: { delimiter: PreviewDelimiter | null; sizeBytes?: number; allowLargeFile?: boolean },
) {
  const opened = await connect();
  const remaining = [...parts];
  let pulls = 0;
  opened.worker.addEventListener("message", (event: MessageEvent<TextPreviewResult>) => {
    if (event.data.type !== "pull") return;
    pulls++;
    const next = remaining.shift();
    if (next === undefined) opened.send({ type: "end" });
    else {
      const bytes = next.slice().buffer;
      opened.send({ type: "chunk", bytes }, [bytes]);
    }
  });
  const open: OpenRequest = {
    type: "open",
    stream: true,
    sizeBytes: input.sizeBytes ?? parts.reduce((sum, part) => sum + part.length, 0),
    allowLargeFile: input.allowLargeFile,
    delimiter: input.delimiter,
  };
  opened.send(open);
  await opened.indexed();
  await opened.pageRows(0);
  return { ...opened, pulls: () => pulls };
}

// "배정번호,건조 1존 OP\n102410,75.6648\n" encoded as CP949.
const CP949 = new Uint8Array([
  0xb9, 0xe8, 0xc1, 0xa4, 0xb9, 0xf8, 0xc8, 0xa3, 0x2c, 0xb0, 0xc7, 0xc1, 0xb6, 0x20, 0x31, 0xc1,
  0xb8, 0x20, 0x4f, 0x50, 0x0a, 0x31, 0x30, 0x32, 0x34, 0x31, 0x30, 0x2c, 0x37, 0x35, 0x2e, 0x36,
  0x36, 0x34, 0x38, 0x0a,
]);

describe("large-text worker", () => {
  test("pages a TSV without a file BOM the same way as parsing it whole", async () => {
    const text = `${"a\tb\n".repeat(PREVIEW_PAGE_ROWS)}﻿"kept"\tlast\n`;
    const opened = await openWorker(text, "\t");

    expect(await opened.page(0)).toEqual(
      parseDelimitedPreview(text, "\t").rows.slice(0, PREVIEW_PAGE_ROWS),
    );
    expect(await opened.page(1)).toEqual([['﻿"kept"', "last"]]);
  });

  test("detects a semicolon CSV streamed with quotes and line breaks across chunks", async () => {
    const encoder = new TextEncoder();
    const parts = [
      "﻿\r",
      "\n\r",
      "\nName, full;Role\r",
      '\nDoe, Jane;Engineer\r\n\r\nPri"nce;"Writer\r\nand "',
      '"artist"""\r\n""',
    ].map((part) => encoder.encode(part));
    const opened = await openStream(parts, { delimiter: "," });

    expect(await opened.page(0)).toEqual([
      ["Name, full", "Role"],
      ["Doe, Jane", "Engineer"],
      [""],
      ['Pri"nce', 'Writer\r\nand "artist"'],
      [""],
    ]);
  });

  test("shows a CP949 CSV as Korean instead of GB18030 Chinese", async () => {
    const opened = await openStream([CP949], { delimiter: "," });

    expect(await opened.page(0)).toEqual([
      ["배정번호", "건조 1존 OP"],
      ["102410", "75.6648"],
    ]);
  });

  test("copy returns the decoded text of a streamed file", async () => {
    const opened = await openStream([CP949], { delimiter: "," });

    expect(await opened.copy()).toBe("배정번호,건조 1존 OP\n102410,75.6648\n");
  });

  test("a stream over the cap fails before it pulls, and Load anyway lets it start", async () => {
    const refused = await connect();
    refused.send({
      type: "open",
      stream: true,
      sizeBytes: LARGE_TEXT_MAX_BYTES + 1,
      delimiter: null,
    });
    const [error] = await refused.until(
      () => (refused.errors().length > 0 ? refused.errors() : undefined),
      false,
    );
    expect(error).toMatchObject({
      operation: "open",
      code: "documentTooLarge",
      sizeBytes: LARGE_TEXT_MAX_BYTES + 1,
    });
    expect(refused.count("pull")).toBe(0);

    const allowed = await connect();
    allowed.send({
      type: "open",
      stream: true,
      sizeBytes: LARGE_TEXT_MAX_BYTES + 1,
      allowLargeFile: true,
      delimiter: null,
    });
    await allowed.until(() => (allowed.count("pull") > 0 ? true : undefined));
    expect(allowed.count("pull")).toBe(1);
    expect(allowed.errors()).toEqual([]);
  });

  test("a late chunk after a failure does not replace it", async () => {
    const opened = await connect();
    opened.send({ type: "open", stream: true, sizeBytes: 12, delimiter: null });
    await opened.until(() => (opened.count("pull") === 1 ? true : undefined));
    const first = new TextEncoder().encode("a\0b\n").buffer;
    opened.send({ type: "chunk", bytes: first }, [first]);
    await opened.until(() => (opened.errors().length > 0 ? true : undefined), false);

    // The window answers the pull that was still open when the worker failed.
    const late = new TextEncoder().encode("more\n").buffer;
    opened.send({ type: "chunk", bytes: late }, [late]);
    opened.send({ type: "end" });
    // The worker handles messages in order: its reply to this copy follows the late ones.
    opened.send({ type: "copy" });
    await opened.until(() => (opened.errorsFor("copy").length > 0 ? true : undefined), false);

    expect(opened.errorsFor("open")).toHaveLength(1);
    expect(opened.errors()[0]).toMatchObject({ code: "textBinary" });
    expect(opened.crashes).toEqual([]);
  });

  test("copy before the end fails", async () => {
    const opened = await connect();
    opened.send({ type: "open", stream: true, sizeBytes: 100, delimiter: null });
    await opened.until(() => (opened.count("pull") === 1 ? true : undefined));
    const first = new TextEncoder().encode("line\n").buffer;
    opened.send({ type: "chunk", bytes: first }, [first]);
    opened.send({ type: "copy" });

    const [error] = await opened.until(() => {
      const copies = opened.errorsFor("copy");
      return copies.length > 0 ? copies : undefined;
    }, false);
    expect(error).toMatchObject({ operation: "copy", code: "textCopyBeforeLoaded" });
  });
});
