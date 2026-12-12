// Ported from t3code (MIT), apps/web/src/components/files/largeText.worker.test.ts @ 5769aab5. See ../LICENSE.t3code
import { afterEach, describe, expect, test } from "vitest";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import { parseDelimitedPreview, type PreviewDelimiter } from "../delimited/delimited";
import { PREVIEW_PAGE_ROWS, type TextPreviewResult } from "./protocol";

let worker: Worker | null = null;

afterEach(() => {
  worker?.terminate();
  worker = null;
});

/** Opens the built worker on the text and resolves once its index is complete and page 0 arrived. */
async function openWorker(text: string, delimiter: PreviewDelimiter | null) {
  const engines = await ensurePreviewEngines();
  const started = new Worker(engines.urls.largeTextWorker, { type: "module" });
  worker = started;
  const messages: TextPreviewResult[] = [];
  const waiting = new Set<() => void>();
  started.addEventListener("message", (event: MessageEvent<TextPreviewResult>) => {
    messages.push(event.data);
    // A check removes itself once it settles; deleting from a Set during iteration is safe.
    for (const check of waiting) check();
  });
  const until = <T>(find: () => T | undefined) =>
    new Promise<T>((resolve, reject) => {
      const check = () => {
        const error = messages.find((message) => message.type === "error");
        if (error) {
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
  const pageRows = (index: number) =>
    until(() => {
      for (const message of messages) {
        if (message.type === "page" && message.index === index) return message.rows;
      }
      return undefined;
    });
  // A Worker has no target origin.
  // oxlint-disable-next-line unicorn/require-post-message-target-origin
  started.postMessage({ type: "open", text, delimiter });
  await until(() =>
    messages.some((message) => message.type === "meta" && message.complete) ? true : undefined,
  );
  await pageRows(0);
  return {
    async page(index: number) {
      const before = messages.length;
      // oxlint-disable-next-line unicorn/require-post-message-target-origin
      started.postMessage({ type: "page", index });
      return until(() => {
        for (const message of messages.slice(before)) {
          if (message.type === "page" && message.index === index) return message.rows;
        }
        return undefined;
      });
    },
  };
}

describe("large-text worker", () => {
  test("pages a TSV without a file BOM the same way as parsing it whole", async () => {
    const text = `${"a\tb\n".repeat(PREVIEW_PAGE_ROWS)}﻿"kept"\tlast\n`;
    const opened = await openWorker(text, "\t");

    expect(await opened.page(0)).toEqual(
      parseDelimitedPreview(text, "\t").rows.slice(0, PREVIEW_PAGE_ROWS),
    );
    expect(await opened.page(1)).toEqual([['﻿"kept"', "last"]]);
  });
});
