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

const ODP_NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"';
const slide = (name: string, body: string) =>
  `<draw:page draw:name="${name}"><draw:frame><draw:text-box>${body}</draw:text-box></draw:frame></draw:page>`;
const NUMBER = "<text:page-number>&lt;number&gt;</text:page-number>";
const DECK = `<office:document-content ${ODP_NS}><office:body><office:presentation>${slide("Intro", `<text:p>Slide ${NUMBER}</text:p>`)}${slide(" ", `<text:p>${NUMBER} of 2</text:p>`)}</office:presentation></office:body></office:document-content>`;

describe("the OpenDocument worker for presentations", () => {
  it("opens a presentation in the shipped worker", async () => {
    const bytes = await new JSZip()
      .file("mimetype", "application/vnd.oasis.opendocument.presentation", {
        compression: "STORE",
      })
      .file("content.xml", DECK)
      .generateAsync({ type: "arraybuffer" });
    const worker = await startWorker();
    try {
      expect(await reply(worker, { type: "open", kind: "odp", bytes }, [bytes])).toEqual({
        type: "document",
        navigation: "slide",
        pages: [
          { title: "Intro", html: "<p>Slide 1</p>" },
          { title: undefined, html: "<p>2 of 2</p>" },
        ],
      });
    } finally {
      worker.terminate();
    }
  });
});
