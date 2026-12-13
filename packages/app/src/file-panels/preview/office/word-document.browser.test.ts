import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands } from "vitest/browser";
import type { RecordedRequests } from "../../../../test-stubs/browser-request-recording";
import { ensurePreviewEngines } from "../../../file-preview/engines/preview-engines";
import { createWorkerClient } from "../worker-rpc";
import type { WordMethods, WordPageSize } from "./word-protocol";

declare module "vitest/browser" {
  interface BrowserCommands {
    startRequestRecording(origin: string): Promise<void>;
    stopRequestRecording(): Promise<RecordedRequests>;
  }
}

const WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

// A contents link on page 1, 19 chapters of one page each, and an appendix that holds the bookmark.
// The first page also sets text in a family no font pack bundles and in CJK, so the fonts the
// engine asks for are the ones a reader would hit.
async function documentWithContents(): Promise<Uint8Array> {
  const opening =
    '<w:p><w:r><w:rPr><w:rFonts w:ascii="Lobster" w:hAnsi="Lobster"/><w:sz w:val="48"/></w:rPr><w:t>Paseo preview</w:t></w:r></w:p>' +
    '<w:p><w:r><w:rPr><w:sz w:val="48"/></w:rPr><w:t>漢字 こんにちは</w:t></w:r></w:p>' +
    '<w:p><w:hyperlink w:anchor="appendix"><w:r><w:t>Appendix</w:t></w:r></w:hyperlink></w:p>';
  const chapters = Array.from(
    { length: 19 },
    (_, index) =>
      `<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Chapter ${index + 1}</w:t></w:r></w:p>` +
      "<w:p><w:r><w:t>Chapter text</w:t></w:r></w:p>".repeat(19),
  ).join("");
  const appendix =
    '<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:bookmarkStart w:id="1" w:name="appendix"/><w:r><w:t>Appendix details</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>';
  return new JSZip()
    .file(
      "[Content_Types].xml",
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    )
    .file(
      "_rels/.rels",
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    )
    .file(
      "word/document.xml",
      `<w:document xmlns:w="${WORD_NS}"><w:body>${opening}${chapters}${appendix}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`,
    )
    .generateAsync({ type: "uint8array" });
}

function darkPixels(bitmap: ImageBitmap): number {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("2d canvas is unavailable");
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
  let dark = 0;
  for (let index = 0; index < data.length; index += 4) {
    if (
      data[index + 3] > 128 &&
      data[index] < 100 &&
      data[index + 1] < 100 &&
      data[index + 2] < 100
    )
      dark += 1;
  }
  return dark;
}

describe("Word document worker", () => {
  let recorded: RecordedRequests | null = null;

  beforeEach(async () => {
    await commands.startRequestRecording(location.origin);
  });

  afterEach(async () => {
    // A failing test still has to release the context-wide route.
    recorded ??= await commands.stopRequestRecording().catch(() => null);
    recorded = null;
  });

  test("lays out, paints and follows a bookmark using only files from this origin", async () => {
    const engines = await ensurePreviewEngines();
    const worker = new Worker(engines.urls.wordDocumentWorker, { type: "module" });
    const client = createWorkerClient<WordMethods>(worker, { timeoutMs: 60_000 });

    let pages: readonly WordPageSize[];
    let dark: number;
    let spans: Awaited<ReturnType<typeof client.call<"text">>>;
    let target: Awaited<ReturnType<typeof client.call<"bookmark">>>;
    try {
      const bytes = await documentWithContents();
      const opened = await client.call("open", { bytes: bytes.buffer as ArrayBuffer });
      pages = opened.pages;
      for (let step = 0; step < 10_000; step += 1) {
        const reply = await client.call("layout", undefined);
        if (reply.done) {
          pages = reply.pages;
          break;
        }
      }
      const painted = await client.call("paint", { index: 0, scale: 1, ratio: 1 });
      if (!painted) throw new Error("Page 1 painted nothing");
      dark = darkPixels(painted.bitmap);
      painted.bitmap.close();
      spans = await client.call("text", { index: 0 });
      target = await client.call("bookmark", { name: "appendix" });
    } finally {
      client.close();
    }
    recorded = await commands.stopRequestRecording();
    const { sameOrigin, external, failed } = recorded;

    expect(pages).toHaveLength(21);
    expect(dark).toBeGreaterThan(200);
    expect(spans.find((span) => span.text.includes("Appendix"))?.link).toEqual({
      kind: "internal",
      bookmark: "appendix",
    });
    expect(target?.index).toBe(20);
    expect(target?.y).toBeGreaterThan(0);
    expect(external).toEqual([]);
    expect(sameOrigin.some((url) => url.includes("/npm/@betteroffice/fonts-cjk@"))).toBe(true);
    expect(failed.filter((url) => url.includes("/preview-engines/"))).toEqual([]);
  }, 120_000);
});
