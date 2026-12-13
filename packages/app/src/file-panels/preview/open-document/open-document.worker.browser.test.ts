// Ported from t3code (MIT), apps/web/src/components/files/AttachmentFilePreview.browser.test.tsx @ 5769aab5. See ../LICENSE.t3code
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import type { OpenDocumentRequest, OpenDocumentResult } from "./open-document-protocol";

async function startWorker() {
  const engines = await ensurePreviewEngines();
  return new Worker(engines.urls.openDocumentWorker, { type: "module" });
}

function reply(worker: Worker, request: OpenDocumentRequest, transfer: Transferable[] = []) {
  const response = new Promise<OpenDocumentResult>((resolve) =>
    worker.addEventListener(
      "message",
      (event: MessageEvent<OpenDocumentResult>) => resolve(event.data),
      { once: true },
    ),
  );
  worker.postMessage(request, transfer);
  return response;
}

describe("the OpenDocument worker", () => {
  it("bounds odt image pixels before returning browser markup", async () => {
    const canvas = new OffscreenCanvas(2, 3);
    canvas.getContext("2d");
    const blob = await canvas.convertToBlob({ type: "image/png" });
    for (const width of [2, 12000]) {
      const image = await blob.arrayBuffer();
      const view = new DataView(image);
      view.setUint32(16, width);
      view.setUint32(20, width === 2 ? 3 : 12000);
      const archive = new JSZip();
      archive.file("cover.png", image);
      archive.file(
        "content.xml",
        '<office:document><office:text><text:p>retained caption</text:p><draw:image xlink:href="cover.png"/></office:text></office:document>',
      );
      const bytes = await archive.generateAsync({ type: "arraybuffer" });
      const worker = await startWorker();
      try {
        const result = await reply(worker, { type: "open", kind: "odt", bytes }, [bytes]);
        expect(result.type).toBe("document");
        const html = (result as Extract<OpenDocumentResult, { type: "document" }>).pages[0]!.html;
        expect(html.includes("<img")).toBe(width === 2);
        expect(html).toContain("retained caption");
      } finally {
        worker.terminate();
      }
    }
  });

  it("asks for the password, refuses a wrong one, and opens the document with the right one", async () => {
    const bytes = await fetch(new URL("./test-fixtures/locked.odt", import.meta.url)).then(
      (response) => response.arrayBuffer(),
    );
    const worker = await startWorker();
    try {
      expect(await reply(worker, { type: "open", kind: "odt", bytes }, [bytes])).toEqual({
        type: "password",
        incorrect: false,
      });
      expect(await reply(worker, { type: "unlock", password: "wrong" })).toEqual({
        type: "password",
        incorrect: true,
      });
      expect(await reply(worker, { type: "unlock", password: "open me" })).toEqual({
        type: "document",
        navigation: "page",
        pages: [{ title: undefined, html: "<p>Unlocked Writer</p>" }],
      });
    } finally {
      worker.terminate();
    }
  });

  it("reports a coded failure for a file that is not a zip", async () => {
    const bytes = new TextEncoder().encode("not a zip").buffer;
    const worker = await startWorker();
    try {
      const result = await reply(worker, { type: "open", kind: "odt", bytes }, [bytes]);
      expect(result).toMatchObject({ type: "error", code: "zipUnreadable" });
    } finally {
      worker.terminate();
    }
  });
});
