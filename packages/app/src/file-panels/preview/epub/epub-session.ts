// Ported from t3code (MIT), apps/web/src/components/files/officePreview.worker.ts (EPUB branch) @ 5769aab5. See ../LICENSE.t3code
import { boundedArchive } from "../office/office-archive";
import { PreviewError, previewFailure } from "../preview-failure";
import { previewUnlock } from "../preview-unlock";
import { openEpub } from "./epub-parse";
import type { EpubRequest, EpubResult } from "./epub-protocol";

type OpenRequest = Exclude<EpubRequest, { type: "unlock" }>;

/**
 * One open book. The worker on web and Electron and the page inside the native WebView both run
 * it: they feed `receive` with requests and send each reply to the window or the app.
 */
export function createEpubSession(reply: (result: EpubResult) => void) {
  let epub: Awaited<ReturnType<typeof openEpub>> | undefined;
  let pendingPage: number | undefined;
  let rendering = false;
  let assets: string[] = [];

  async function renderRequested(book: NonNullable<typeof epub>) {
    while (pendingPage !== undefined) {
      const index = pendingPage;
      pendingPage = undefined;
      const result = await book
        .page(index)
        .catch((cause: unknown) => previewFailure(cause, "previewFailed"));
      if (pendingPage !== undefined && pendingPage !== index) {
        if ("assets" in result) for (const url of result.assets) URL.revokeObjectURL(url);
        continue;
      }
      for (const url of assets) URL.revokeObjectURL(url);
      if ("assets" in result) {
        const { assets: urls, ...page } = result;
        assets = urls;
        reply({ type: "epub-page", index, result: page });
      } else {
        assets = [];
        reply({ type: "epub-page", index, result });
      }
      pendingPage = undefined;
    }
  }

  async function handle(input: OpenRequest, password?: string) {
    if (input.type === "epub-page") {
      const book = epub;
      if (!book) throw new PreviewError("epubNoChapters");
      pendingPage = input.index;
      if (rendering) return;
      rendering = true;
      try {
        await renderRequested(book);
      } finally {
        rendering = false;
      }
      return;
    }
    const { archive } = await boundedArchive({ ...input, kind: "epub" }, password);
    const { page, ...book } = await openEpub(archive);
    epub = { page, ...book };
    reply({ type: "epub", ...book });
  }

  const receive = previewUnlock<OpenRequest>(handle, reply, "previewFailed");
  return { receive: (request: EpubRequest) => receive(request) };
}
