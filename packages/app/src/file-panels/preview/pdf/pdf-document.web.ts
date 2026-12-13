// Ported from t3code (MIT), apps/web/src/components/files/pdfDocument.ts @ 5769aab5. See ../LICENSE.t3code
import { EngineLoadError } from "@/file-preview/engines/engine-load-error";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import type {
  PreviewEngineModules,
  PreviewEngineUrls,
} from "@/file-preview/engines/preview-engine-types";

export type PdfJs = PreviewEngineModules["pdfjs"];

export interface PdfEngine {
  readonly pdfjs: PdfJs;
  readonly urls: PreviewEngineUrls;
}

/**
 * Loads the engine host and the pdf.js module. A failure of either is an `EngineLoadError`, so the
 * viewer shows the same "engine could not be loaded" text for both. Nothing is cached here: Try
 * again calls this again and the host imports the module from a fresh URL.
 */
export async function loadPdfEngine(): Promise<PdfEngine> {
  const engines = await ensurePreviewEngines();
  try {
    return { pdfjs: await engines.load("pdfjs"), urls: engines.urls };
  } catch (cause) {
    throw new EngineLoadError(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

/**
 * One PDFWorker on the attempt's own worker. The shipped pdfjs-dist declarations type the
 * constructor's `port` as `null`, although the runtime takes a Worker (`PDFWorkerParameters` in the
 * same declarations says `Worker`), so the parameter type is widened here and nowhere else. The
 * page-wide `GlobalWorkerOptions.workerSrc` is never set: after one failed worker pdf.js disables
 * workers for the whole page.
 */
export function portWorker(pdfjs: PdfJs, port: Worker): InstanceType<PdfJs["PDFWorker"]> {
  const params = { port } as unknown as ConstructorParameters<typeof pdfjs.PDFWorker>[0];
  return new pdfjs.PDFWorker(params);
}

/**
 * Starts opening a document on the attempt's worker. pdf.js transfers the buffer it gets, which
 * detaches it, and the bounded read keeps its bytes in state, so it gets a copy.
 */
export function openPdf(
  engine: PdfEngine,
  pdfWorker: InstanceType<PdfJs["PDFWorker"]>,
  bytes: Uint8Array,
): ReturnType<PdfJs["getDocument"]> {
  return engine.pdfjs.getDocument({
    worker: pdfWorker,
    data: bytes.slice(),
    useSystemFonts: true,
    cMapUrl: engine.urls.pdfjsCMaps,
    cMapPacked: true,
    standardFontDataUrl: engine.urls.pdfjsStandardFonts,
    wasmUrl: engine.urls.pdfjsWasm,
    useWasm: true,
    canvasMaxAreaInBytes: 32 * 1024 * 1024,
  });
}
