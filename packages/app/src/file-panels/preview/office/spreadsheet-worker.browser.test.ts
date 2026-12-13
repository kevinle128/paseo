import { toTsv } from "@betteroffice/xlsx/headless";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { commands } from "vitest/browser";
import type { RecordedRequests } from "../../../../test-stubs/browser-request-recording";
import { ensurePreviewEngines } from "../../../file-preview/engines/preview-engines";
import { createWorkerClient } from "../worker-rpc";
import type { SheetMethods } from "./sheet-protocol";

declare module "vitest/browser" {
  interface BrowserCommands {
    startRequestRecording(origin: string): Promise<void>;
    stopRequestRecording(): Promise<RecordedRequests>;
    setTimezone(timezoneId: string): Promise<void>;
  }
}

const VIEW = { digitWidth: 7, themeFonts: { major: "Calibri Light", minor: "Calibri" } };
const RELATIONSHIPS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

// One sheet with a number and a date. Serial 46023 is 1 January 2026.
async function datesWorkbook(): Promise<ArrayBuffer> {
  const archive = new JSZip();
  archive.file(
    "xl/workbook.xml",
    `<workbook xmlns:r="${RELATIONSHIPS}"><sheets><sheet name="Dates" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  archive.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships><Relationship Id="rId1" Type="${RELATIONSHIPS}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
  );
  archive.file(
    "xl/styles.xml",
    '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
  );
  archive.file(
    "xl/worksheets/sheet1.xml",
    '<worksheet><sheetData><row r="1"><c r="A1" s="1"><v>46023</v></c><c r="B1"><v>42</v></c></row></sheetData></worksheet>',
  );
  return archive.generateAsync({ type: "arraybuffer" });
}

// Two text cells in Calibri, a face the engine answers with its metric twin Carlito.
async function textWorkbook(): Promise<ArrayBuffer> {
  const archive = new JSZip();
  archive.file(
    "xl/workbook.xml",
    `<workbook xmlns:r="${RELATIONSHIPS}"><sheets><sheet name="Notes" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  archive.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships><Relationship Id="rId1" Type="${RELATIONSHIPS}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
  );
  archive.file(
    "xl/styles.xml",
    '<styleSheet><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><cellXfs count="1"><xf numFmtId="0" fontId="0"/></cellXfs></styleSheet>',
  );
  archive.file(
    "xl/worksheets/sheet1.xml",
    '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Hello</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>World</t></is></c></row></sheetData></worksheet>',
  );
  return archive.generateAsync({ type: "arraybuffer" });
}

describe("Excel workbook worker", () => {
  let recorded: RecordedRequests | null = null;

  beforeEach(async () => {
    await commands.startRequestRecording(location.origin);
  });

  afterEach(async () => {
    // A failing test still has to release the context-wide route and the time zone.
    recorded ??= await commands.stopRequestRecording().catch(() => null);
    recorded = null;
    await commands.setTimezone("");
  });

  test("opens a workbook, paints a frame and copies its cells using only files from this origin", async () => {
    const engines = await ensurePreviewEngines();
    const worker = new Worker(engines.urls.spreadsheetWorker, { type: "module" });
    const client = createWorkerClient<SheetMethods>(worker, { timeoutMs: 60_000 });

    let tabs: readonly { readonly name: string }[] | undefined;
    let frameWidth = 0;
    let copied: string | undefined;
    try {
      const opened = await client.call("open", { bytes: await textWorkbook(), view: VIEW });
      tabs = opened?.tabs;
      const frame = await client.call("frame", {
        sheet: 0,
        x: 0,
        y: 0,
        width: 400,
        height: 300,
        ratio: 1,
        offset: { x: 0, y: 0 },
        wider: undefined,
      });
      frameWidth = frame?.bitmap.width ?? 0;
      frame?.bitmap.close();
      copied = await client.call("copy", {
        sheet: 0,
        range: { top: 0, bottom: 1, left: 0, right: 0 },
      });
    } finally {
      client.close();
    }
    recorded = await commands.stopRequestRecording();
    const { sameOrigin, external, failed } = recorded;

    expect(tabs?.map((tab) => tab.name)).toEqual(["Notes"]);
    expect(frameWidth).toBeGreaterThan(0);
    // The worker builds the text with the same function, so the test does not guess separators.
    expect(copied).toBe(
      toTsv([[{ input: "Hello", isFormula: false }], [{ input: "World", isFormula: false }]]),
    );
    expect(external).toEqual([]);
    expect(sameOrigin.some((url) => url.endsWith("/xlsx/generated/xlsx_wasm_bg.wasm"))).toBe(true);
    expect(
      sameOrigin.some(
        (url) => url.includes("/npm/@betteroffice/fonts-latin@") && url.includes("Carlito-Regular"),
      ),
    ).toBe(true);
    // A workbook with no CJK text fetches no CJK slice.
    expect(sameOrigin.filter((url) => /\/c\d{3}\.zst$/.test(url))).toEqual([]);
    expect(failed.filter((url) => url.includes("/preview-engines/"))).toEqual([]);
  }, 120_000);

  test("keeps a date on its calendar day when the browser is west of UTC", async () => {
    await commands.setTimezone("America/Los_Angeles");
    const engines = await ensurePreviewEngines();
    const worker = new Worker(engines.urls.spreadsheetWorker, { type: "module" });
    const client = createWorkerClient<SheetMethods>(worker, { timeoutMs: 60_000 });
    try {
      await client.call("open", { bytes: await datesWorkbook(), view: VIEW });
      const cells = await client.call("cells", {
        sheet: 0,
        range: { top: 0, bottom: 0, left: 0, right: 0 },
      });
      expect(cells[0]![0]).toMatch(/^1\/1\/(26|2026)$/);
    } finally {
      client.close();
    }
  }, 120_000);
});
