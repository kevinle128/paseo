import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import type { OpenDocumentRequest, OpenDocumentResult } from "./open-document-protocol";

const NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';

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

/** 150 one-column rows: "Shipment 1" to "Shipment 147", a signed number, a signed string, a last row. */
async function shipments(): Promise<ArrayBuffer> {
  const rows = Array.from({ length: 150 }, (_, index) => {
    if (index === 147)
      return '<table:table-row><table:table-cell office:value-type="float" office:value="-12.50"><text:p>-12.50</text:p></table:table-cell></table:table-row>';
    if (index === 148)
      return '<table:table-row><table:table-cell office:value-type="string"><text:p>+3</text:p></table:table-cell></table:table-row>';
    const value = index === 149 ? "Final shipment" : `Shipment ${index + 1}`;
    return `<table:table-row><table:table-cell office:value-type="string"><text:p>${value}</text:p></table:table-cell></table:table-row>`;
  });
  return new JSZip()
    .file(
      "content.xml",
      `<office:document-content ${NS}><office:body><office:spreadsheet><table:table table:name="Shipments">${rows.join("")}</table:table></office:spreadsheet></office:body></office:document-content>`,
    )
    .generateAsync({ type: "arraybuffer" });
}

describe("the OpenDocument worker for spreadsheets", () => {
  it("opens a workbook with its first page of rows", async () => {
    const bytes = await shipments();
    const worker = await startWorker();
    try {
      const result = await reply(worker, { type: "open", kind: "ods", bytes }, [bytes]);
      if (result.type !== "ods") throw new Error(`Expected a workbook, got ${result.type}`);
      expect(result.sheets).toHaveLength(1);
      const sheet = result.sheets[0]!;
      expect(sheet.name).toBe("Shipments");
      expect(sheet.rowCount).toBe(150);
      expect(sheet.columns).toBe(1);
      expect(sheet.rows).toHaveLength(32);
      expect(sheet.rows[0]).toEqual(["Shipment 1"]);
      expect(Object.hasOwn(sheet, "signedNumberColumns")).toBe(false);
    } finally {
      worker.terminate();
    }
  }, 60_000);

  it("sends later pages and the whole sheet as text", async () => {
    const bytes = await shipments();
    const worker = await startWorker();
    try {
      await reply(worker, { type: "open", kind: "ods", bytes }, [bytes]);
      const page = await reply(worker, { type: "sheet-page", sheet: 0, index: 4 });
      expect(page).toMatchObject({ type: "sheet-page", sheet: 0, index: 4 });
      const rows = "rows" in page ? page.rows : [];
      expect(rows).toHaveLength(22);
      expect(rows.at(-1)).toEqual(["Final shipment"]);

      const copy = await reply(worker, { type: "sheet-copy", sheet: 0 });
      expect(copy.type).toBe("sheet-copy");
      const lines = "text" in copy ? copy.text.split("\r\n") : [];
      expect(lines).toEqual([
        ...Array.from({ length: 147 }, (_, index) => `Shipment ${index + 1}`),
        "-12.50",
        "'+3",
        "Final shipment",
      ]);
    } finally {
      worker.terminate();
    }
  }, 60_000);

  it("reports a sheet that does not exist", async () => {
    const bytes = await shipments();
    const worker = await startWorker();
    try {
      await reply(worker, { type: "open", kind: "ods", bytes }, [bytes]);
      expect(await reply(worker, { type: "sheet-page", sheet: 5, index: 0 })).toMatchObject({
        type: "error",
        code: "sheetUnavailable",
      });
    } finally {
      worker.terminate();
    }
  }, 60_000);

  it("reports a coded failure for a file that is not a zip", async () => {
    const bytes = new TextEncoder().encode("not a zip").buffer;
    const worker = await startWorker();
    try {
      expect(await reply(worker, { type: "open", kind: "ods", bytes }, [bytes])).toMatchObject({
        type: "error",
        code: "zipUnreadable",
      });
    } finally {
      worker.terminate();
    }
  }, 60_000);
});
