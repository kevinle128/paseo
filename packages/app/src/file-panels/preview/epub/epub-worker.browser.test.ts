// Ported from t3code (MIT), apps/web/src/components/files/AttachmentFilePreview.browser.test.tsx @ 5769aab5. See ../LICENSE.t3code
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import type { EpubRequest, EpubResult } from "./epub-protocol";

async function startWorker() {
  const engines = await ensurePreviewEngines();
  return new Worker(engines.urls.epubWorker, { type: "module" });
}

function reply(worker: Worker, request: EpubRequest, transfer: Transferable[] = []) {
  const response = new Promise<EpubResult>((resolve) =>
    worker.addEventListener("message", (event: MessageEvent<EpubResult>) => resolve(event.data), {
      once: true,
    }),
  );
  worker.postMessage(request, transfer);
  return response;
}

describe("the EPUB worker", () => {
  it("bounds image pixels before returning browser markup", async () => {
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
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      );
      archive.file(
        "book.opf",
        '<package><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>',
      );
      archive.file(
        "chapter.xhtml",
        '<html><body><p>retained caption</p><img src="cover.png"/></body></html>',
      );
      const bytes = await archive.generateAsync({ type: "arraybuffer" });
      const worker = await startWorker();
      try {
        const book = await reply(worker, { type: "open", bytes }, [bytes]);
        if (book.type !== "epub") throw new Error("Expected a book");
        const page = await reply(worker, { type: "epub-page", index: book.first });
        if (page.type !== "epub-page" || !("html" in page.result)) {
          throw new Error("Expected a chapter");
        }
        expect(page.result.html.includes("<img")).toBe(width === 2);
        expect(page.result.html).toContain("retained caption");
      } finally {
        worker.terminate();
      }
    }
  });

  it("reports a coded failure for a file that is not a zip", async () => {
    const bytes = new TextEncoder().encode("not a zip").buffer;
    const worker = await startWorker();
    try {
      const result = await reply(worker, { type: "open", bytes }, [bytes]);
      expect(result).toMatchObject({ type: "error", code: "zipUnreadable" });
    } finally {
      worker.terminate();
    }
  });
});
