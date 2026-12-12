// Vitest browser mode runs each test file in its own document. These tests need that: an engine
// module loads once per document and the loader keeps it, so a file that loaded pdf.js earlier
// would never make the request a blocked-load test waits for.
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands } from "vitest/browser";
import type { RecordedRequests } from "../../../test-stubs/browser-request-recording";
import { PreviewError } from "@/file-panels/preview/preview-failure";
import { previewEngineUrl } from "./engine-url";
import { ensurePreviewEngines } from "./preview-engines";
import type { PreviewEngineModules } from "./preview-engine-types";

declare module "vitest/browser" {
  interface BrowserCommands {
    startRequestRecording(origin: string): Promise<void>;
    stopRequestRecording(): Promise<RecordedRequests>;
    blockRequests(fragment: string): Promise<void>;
    unblockRequests(): Promise<void>;
  }
}

function buildPdf(text: string): Uint8Array {
  const stream = `BT /F1 36 Tf 40 120 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

/**
 * One PDFWorker on the attempt's own worker. The shipped pdfjs-dist declarations type the
 * constructor's `port` as `null`, although the runtime takes a Worker (`PDFWorkerParameters` in the
 * same declarations says `Worker`), so the parameter type is widened here and nowhere else.
 */
function portWorker(pdfjs: PreviewEngineModules["pdfjs"], port: Worker) {
  const params = { port } as unknown as ConstructorParameters<typeof pdfjs.PDFWorker>[0];
  return new pdfjs.PDFWorker(params);
}

/** Rejects with the engine failure a viewer shows, on the worker's first `error` event. */
function workerFailure(worker: Worker): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    worker.addEventListener(
      "error",
      (event) => {
        // The failure is the test's subject; it must not also surface as an uncaught window error.
        event.preventDefault();
        reject(new PreviewError("engineStopped"));
      },
      { once: true },
    );
  });
}

describe("preview engine retry", () => {
  let recorded: RecordedRequests | null = null;

  beforeEach(async () => {
    await commands.startRequestRecording(location.origin);
  });

  afterEach(async () => {
    await commands.unblockRequests();
    // A failing test still has to release the context-wide route.
    recorded ??= await commands.stopRequestRecording().catch(() => null);
    recorded = null;
  });

  async function stopRecording(): Promise<RecordedRequests> {
    recorded = await commands.stopRequestRecording();
    return recorded;
  }

  test("an engine module loads again after a failed load", async () => {
    const engines = await ensurePreviewEngines();

    await commands.blockRequests("/pdfjs/pdf.min.mjs");
    await expect(engines.load("pdfjs")).rejects.toThrow();
    await commands.unblockRequests();

    const pdfjs = await engines.load("pdfjs");
    const { sameOrigin } = await stopRecording();

    expect(typeof pdfjs.getDocument).toBe("function");
    expect(sameOrigin.some((url) => url.endsWith("/pdfjs/pdf.min.mjs?retry=1"))).toBe(true);
    expect(await engines.load("pdfjs")).toBe(pdfjs);
  });

  test("pdf.js opens a page through a port worker of a new attempt after a blocked worker", async () => {
    const engines = await ensurePreviewEngines();
    const pdfjs = await engines.load("pdfjs");
    const data = () => buildPdf("Paseo PDF page");

    await commands.blockRequests("/pdfjs/pdf.worker.min.mjs");
    const blocked = new Worker(previewEngineUrl(engines.urls.pdfjsWorker, 0), { type: "module" });
    await expect(workerFailure(blocked)).rejects.toMatchObject({ code: "engineStopped" });
    blocked.terminate();
    await commands.unblockRequests();

    // Try again: a new attempt makes its own worker and its own PDFWorker. The page-wide worker
    // option is never set, so the failed attempt left nothing behind.
    const worker = new Worker(previewEngineUrl(engines.urls.pdfjsWorker, 1), { type: "module" });
    const pdfWorker = portWorker(pdfjs, worker);
    const firstTask = pdfjs.getDocument({ data: data(), worker: pdfWorker });
    const page = await (await firstTask.promise).getPage(1);
    const text = (await page.getTextContent()).items
      .map((item) => ("str" in item ? item.str : ""))
      .join("");
    // A later read in the same attempt (Load anyway, a change on disk) reuses the worker.
    const secondTask = pdfjs.getDocument({ data: data(), worker: pdfWorker });
    const secondPage = await (await secondTask.promise).getPage(1);
    await firstTask.destroy();
    await secondTask.destroy();
    pdfWorker.destroy();
    worker.terminate();

    expect(text).toBe("Paseo PDF page");
    expect(secondPage.pageNumber).toBe(1);
    expect(pdfjs.GlobalWorkerOptions.workerSrc).toBe("");
  });

  test("a port worker that fails while a document opens rejects the attempt and does not hang", async () => {
    const engines = await ensurePreviewEngines();
    const pdfjs = await engines.load("pdfjs");

    await commands.blockRequests("/pdfjs/pdf.worker.min.mjs");
    const worker = new Worker(previewEngineUrl(engines.urls.pdfjsWorker, 2), { type: "module" });
    const failed = workerFailure(worker);
    const pdfWorker = portWorker(pdfjs, worker);
    const loadingTask = pdfjs.getDocument({
      data: buildPdf("Paseo PDF page"),
      worker: pdfWorker,
    });

    const outcome = await Promise.race([
      Promise.race([loadingTask.promise, failed]).then(
        () => "opened",
        (error: unknown) => error,
      ),
      new Promise((resolve) => setTimeout(() => resolve("hung"), 5000)),
    ]);
    // destroy() waits for a request that a dead worker never answers, so it is never awaited.
    void loadingTask.destroy();
    worker.terminate();

    expect(outcome).toBeInstanceOf(PreviewError);
    expect(outcome).toMatchObject({ code: "engineStopped" });
  }, 15_000);
});
