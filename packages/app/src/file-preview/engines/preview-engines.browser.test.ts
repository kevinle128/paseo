import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands } from "vitest/browser";
import type { RecordedRequests } from "../../../test-stubs/browser-request-recording";
import { darkPixels } from "../../file-panels/preview/office/test-fixtures/dark-pixels";
import { buildDeck } from "../../file-panels/preview/office/test-fixtures/deck";
import { EngineLoadError } from "./engine-load-error";
import { ensurePreviewEngines, loadSqlJs } from "./preview-engines";

declare module "vitest/browser" {
  interface BrowserCommands {
    startRequestRecording(origin: string): Promise<void>;
    stopRequestRecording(): Promise<RecordedRequests>;
    blockRequests(fragment: string): Promise<void>;
    unblockRequests(): Promise<void>;
    fulfillNextRequest(pathname: string, body: string): Promise<void>;
  }
}

const SPREADSHEET_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELATIONSHIP_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_RELATIONSHIP_NS = "http://schemas.openxmlformats.org/package/2006/relationships";

async function buildWorkbook(): Promise<Uint8Array> {
  const archive = new JSZip();
  archive.file(
    "[Content_Types].xml",
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
  );
  archive.file(
    "_rels/.rels",
    `<Relationships xmlns="${PACKAGE_RELATIONSHIP_NS}"><Relationship Id="rId1" Type="${RELATIONSHIP_NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  archive.file(
    "xl/workbook.xml",
    `<workbook xmlns="${SPREADSHEET_NS}" xmlns:r="${RELATIONSHIP_NS}"><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  archive.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships xmlns="${PACKAGE_RELATIONSHIP_NS}"><Relationship Id="rId1" Type="${RELATIONSHIP_NS}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${RELATIONSHIP_NS}/styles" Target="styles.xml"/></Relationships>`,
  );
  // Style 1 names a family that no font pack bundles: a remote font provider would be asked for it.
  archive.file(
    "xl/styles.xml",
    `<styleSheet xmlns="${SPREADSHEET_NS}"><fonts count="2"><font><sz val="14"/><name val="Calibri"/></font><font><sz val="14"/><name val="Lobster"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf fontId="0" applyFont="1"/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>`,
  );
  archive.file(
    "xl/worksheets/sheet1.xml",
    `<worksheet xmlns="${SPREADSHEET_NS}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Paseo preview</t></is></c><c r="B1" t="inlineStr"><is><t>漢字 こんにちは</t></is></c></row><row r="2"><c r="A2" s="1" t="inlineStr"><is><t>Unbundled family</t></is></c></row></sheetData></worksheet>`,
  );
  return archive.generateAsync({ type: "uint8array" });
}

async function darkPixelCount(png: Uint8Array): Promise<{ dark: number; total: number }> {
  const bitmap = await createImageBitmap(new Blob([png as BlobPart], { type: "image/png" }));
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("2d canvas is unavailable");
  context.drawImage(bitmap, 0, 0);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  let dark = 0;
  for (let index = 0; index < data.length; index += 4) {
    const alpha = data[index + 3];
    if (alpha > 128 && data[index] < 100 && data[index + 1] < 100 && data[index + 2] < 100) {
      dark += 1;
    }
  }
  return { dark, total: bitmap.width * bitmap.height };
}

const WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

async function buildDocument(): Promise<Uint8Array> {
  const archive = new JSZip();
  archive.file(
    "[Content_Types].xml",
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  archive.file(
    "_rels/.rels",
    `<Relationships xmlns="${PACKAGE_RELATIONSHIP_NS}"><Relationship Id="rId1" Type="${RELATIONSHIP_NS}/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  // "Lobster" is a family no font pack bundles, so a remote font provider would be asked for it.
  archive.file(
    "word/document.xml",
    `<w:document xmlns:w="${WORD_NS}"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Lobster" w:hAnsi="Lobster"/><w:sz w:val="48"/></w:rPr><w:t>Paseo preview</w:t></w:r></w:p><w:p><w:r><w:rPr><w:sz w:val="48"/></w:rPr><w:t>漢字 こんにちは</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  );
  return archive.generateAsync({ type: "uint8array" });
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

describe("preview engine assets", () => {
  let recorded: RecordedRequests | null = null;

  beforeEach(async () => {
    await commands.startRequestRecording(location.origin);
  });

  afterEach(async () => {
    // A failing test still has to release the context-wide route.
    recorded ??= await commands.stopRequestRecording().catch(() => null);
    recorded = null;
  });

  async function stopRecording(): Promise<RecordedRequests> {
    recorded = await commands.stopRequestRecording();
    return recorded;
  }

  // Runs first: once a host is installed, later calls never fetch the loader again.
  test("a loader that loads without installing the host fails and the next call retries", async () => {
    await commands.fulfillNextRequest("/preview-engines/loader.js", "export {};");

    const rejection = ensurePreviewEngines();
    await expect(rejection).rejects.toThrow("did not install the preview engine host");
    // Viewers tell a host that did not load from their own failures by this type.
    await expect(rejection).rejects.toBeInstanceOf(EngineLoadError);
    expect(document.querySelectorAll('script[src^="/preview-engines/loader.js"]')).toHaveLength(0);

    const host = await ensurePreviewEngines();
    const { sameOrigin } = await stopRecording();

    expect(host).toBe(globalThis.__previewEngines);
    expect(sameOrigin.some((url) => url.endsWith("/preview-engines/loader.js?retry=1"))).toBe(true);
  });

  test("the loader installs one host and a second call reuses it", async () => {
    const host = await ensurePreviewEngines();

    expect(host.base).toBe(`/preview-engines/${host.version}/`);
    expect(await ensurePreviewEngines()).toBe(host);
    expect(document.querySelectorAll('script[src^="/preview-engines/loader.js"]')).toHaveLength(1);
    await expect(host.load("nope" as "xlsx")).rejects.toThrow("Unknown preview engine");
  });

  test("the recorder sees worker requests and blocks those that leave the origin", async () => {
    const source = `fetch("https://cdn.jsdelivr.net/npm/@betteroffice/fonts@0.5.0/dist/decoder/fontpack.wasm").then(() => postMessage("loaded"), () => postMessage("blocked"));`;
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    const worker = new Worker(url);
    const outcome = await new Promise<string>((resolve) => {
      worker.addEventListener("message", (event: MessageEvent<string>) => resolve(event.data), {
        once: true,
      });
    });
    worker.terminate();
    URL.revokeObjectURL(url);

    const { external } = await stopRecording();

    expect(outcome).toBe("blocked");
    expect(external).toEqual([
      "https://cdn.jsdelivr.net/npm/@betteroffice/fonts@0.5.0/dist/decoder/fontpack.wasm",
    ]);
  });

  test("xlsx paints cells from a JSZip workbook with fonts served by this origin", async () => {
    const host = await ensurePreviewEngines();
    const xlsx = await host.load("xlsx");
    const wasm = await (await fetch(host.urls.xlsxWasm)).arrayBuffer();

    const session = await xlsx.openWorkbookSession(await buildWorkbook(), {
      worker: () => new Worker(host.urls.xlsxWorker, { type: "module" }),
      wasm,
      png: true,
    });
    let png: Uint8Array;
    try {
      png = await session.call.renderPng({ sheet: 0, range: "used" }, { scale: 2 });
    } finally {
      await session.dispose();
    }
    const { dark, total } = await darkPixelCount(png);
    const { sameOrigin, external } = await stopRecording();

    expect(dark).toBeGreaterThan(200);
    expect(dark).toBeLessThan(total / 2);
    // Latin and CJK faces come from the copied font packs, not a CDN.
    expect(sameOrigin.some((url) => url.includes("/npm/@betteroffice/fonts-latin@"))).toBe(true);
    expect(sameOrigin.some((url) => url.includes("/npm/@betteroffice/fonts-cjk@"))).toBe(true);
    expect(external).toEqual([]);
  });

  test("docx paints a page with an unbundled font family without leaving the origin", async () => {
    const host = await ensurePreviewEngines();
    const docx = await host.load("docx");

    const session = await docx.createYrsSession();
    let png: Uint8Array;
    try {
      session.openDocx(await buildDocument(), true);
      png = await session.renderPng({ page: 0 }, { scale: 1 });
    } finally {
      session.destroy();
    }
    const { dark } = await darkPixelCount(png);
    const { sameOrigin, external } = await stopRecording();

    expect(dark).toBeGreaterThan(200);
    expect(sameOrigin.some((url) => url.includes("/docx/generated/edit/docx_edit_bg.wasm"))).toBe(
      true,
    );
    expect(external).toEqual([]);
  });

  test("pptx paints a slide from a JSZip deck without leaving the origin", async () => {
    const engines = await ensurePreviewEngines();
    const pptx = await engines.load("pptx");
    await pptx.initWasm(engines.urls.pptxWasm);

    const deck = pptx.openPresentation(await buildDeck());
    let dark: number;
    try {
      const snapshot = deck.snapshot();
      expect(snapshot.slides).toHaveLength(2);
      expect(snapshot.widthEmu / 9525).toBe(960);
      const canvas = new OffscreenCanvas(960, 540);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("2d canvas is unavailable");
      await pptx.paintSlide(
        context as unknown as CanvasRenderingContext2D,
        deck.layoutSlide(0),
        1,
        1,
        { resolveImage: async () => null },
      );
      dark = darkPixels(canvas);
    } finally {
      deck.dispose();
    }
    const { sameOrigin, external, failed } = await stopRecording();

    expect(dark).toBeGreaterThan(20_000);
    expect(sameOrigin.some((url) => url.endsWith("/pptx/generated/pptx_wasm_bg.wasm"))).toBe(true);
    expect(external).toEqual([]);
    expect(failed.filter((url) => url.includes("/preview-engines/"))).toEqual([]);
  });

  test("pdf.js renders page 1 and extracts its text", async () => {
    const host = await ensurePreviewEngines();
    const pdfjs = await host.load("pdfjs");
    pdfjs.GlobalWorkerOptions.workerSrc = host.urls.pdfjsWorker;

    const loadingTask = pdfjs.getDocument({
      data: buildPdf("Paseo PDF page"),
      cMapUrl: host.urls.pdfjsCMaps,
      cMapPacked: true,
      standardFontDataUrl: host.urls.pdfjsStandardFonts,
      wasmUrl: host.urls.pdfjsWasm,
    });
    const document_ = await loadingTask.promise;
    const page = await document_.getPage(1);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = window.document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const canvasContext = canvas.getContext("2d");
    if (!canvasContext) throw new Error("2d canvas is unavailable");
    await page.render({ canvasContext, canvas, viewport }).promise;
    const text = (await page.getTextContent()).items
      .map((item) => ("str" in item ? item.str : ""))
      .join("");
    const { data } = canvasContext.getImageData(0, 0, canvas.width, canvas.height);
    let dark = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (data[index] < 100 && data[index + 3] > 128) dark += 1;
    }
    await loadingTask.destroy();
    const { sameOrigin, external } = await stopRecording();

    expect(text).toBe("Paseo PDF page");
    expect(dark).toBeGreaterThan(200);
    expect(sameOrigin.some((url) => url.includes("/pdfjs/pdf.worker.min.mjs"))).toBe(true);
    expect(external).toEqual([]);
  });

  test("sql.js loads again after a failed load", async () => {
    // Emscripten also aborts its module with a second, unhandled rejection that this test expects.
    const swallowAbort = (event: PromiseRejectionEvent) => event.stopImmediatePropagation();
    window.addEventListener("unhandledrejection", swallowAbort, { capture: true });
    await commands.blockRequests("/sqljs/sql-wasm.wasm");
    try {
      await expect(loadSqlJs()).rejects.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      await commands.unblockRequests();
      window.removeEventListener("unhandledrejection", swallowAbort, { capture: true });
    }

    const SQL = await loadSqlJs();
    const database = new SQL.Database();
    const [result] = database.exec("select 1 + 1 as two");
    database.close();

    const { sameOrigin, external } = await stopRecording();

    expect(result.values).toEqual([[2]]);
    expect(sameOrigin.some((url) => url.endsWith("/sqljs/sql-wasm.wasm"))).toBe(true);
    expect(external).toEqual([]);
  });

  test("sql.js opens a database image through the copied WASM", async () => {
    const SQL = await loadSqlJs();
    const source = new SQL.Database();
    source.run("create table t (id integer primary key, name text)");
    source.run("insert into t (name) values ('alpha'), ('beta')");
    const image = source.export();
    source.close();

    const reopened = new SQL.Database(image);
    const [result] = reopened.exec("select id, name from t order by id");
    reopened.close();
    const { external } = await stopRecording();

    expect(result.values).toEqual([
      [1, "alpha"],
      [2, "beta"],
    ]);
    expect(external).toEqual([]);
  });
});
