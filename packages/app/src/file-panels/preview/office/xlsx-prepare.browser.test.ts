import JSZip from "jszip";
import { describe, expect, test } from "vitest";
import { ensurePreviewEngines } from "../../../file-preview/engines/preview-engines";
import type { OfficePrepareResult } from "./office-prepare-protocol";

const RELATIONSHIPS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** A workbook whose one sheet reaches a far cell, so the prepare step has a range to bound. */
async function workbookReaching(ref: string): Promise<ArrayBuffer> {
  const row = ref.replace(/\D/g, "");
  const archive = new JSZip();
  archive.file(
    "xl/workbook.xml",
    `<workbook xmlns:r="${RELATIONSHIPS}"><sheets><sheet name="Sheet" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  // A relationship target that is not the usual path must get the same bounds.
  archive.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships><Relationship Id="rId1" Type="${RELATIONSHIPS}/worksheet" Target="custom.xml"/></Relationships>`,
  );
  archive.file(
    "xl/custom.xml",
    `<worksheet><dimension ref="A1:${ref}"/><sheetData><row r="1"><c r="A1"><v>7</v></c></row><row r="${row}"><c r="${ref}"><v>9</v></c></row></sheetData></worksheet>`,
  );
  return archive.generateAsync({ type: "arraybuffer" });
}

async function prepare(bytes: ArrayBuffer): Promise<OfficePrepareResult> {
  const engines = await ensurePreviewEngines();
  const worker = new Worker(engines.urls.officePrepareWorker, { type: "module" });
  try {
    return await new Promise<OfficePrepareResult>((resolve, reject) => {
      worker.addEventListener(
        "message",
        (event: MessageEvent<OfficePrepareResult>) => resolve(event.data),
        { once: true },
      );
      worker.addEventListener("error", (event) => reject(new Error(event.message)), {
        once: true,
      });
      worker.postMessage({ type: "open", kind: "xlsx", bytes }, [bytes]);
    });
  } finally {
    worker.terminate();
  }
}

describe("Excel prepare step", () => {
  test("cuts a sheet that reaches column XFD at row 200 before it pads the cells", async () => {
    const result = await prepare(await workbookReaching("XFD200"));

    expect(result.type).toBe("prepared");
    if (result.type !== "prepared") throw new Error("Expected a prepared workbook");
    expect(result.truncated).toBe(true);
    const archive = await JSZip.loadAsync(result.bytes);
    const sheet = new DOMParser().parseFromString(
      await archive.file("xl/custom.xml")!.async("string"),
      "application/xml",
    );
    expect(sheet.querySelector('c[r="A1"] v')?.textContent).toBe("7");
    expect(sheet.querySelectorAll("row").length).toBeLessThanOrEqual(500);
    expect(sheet.querySelector('c[r="XFD200"]')).toBeNull();
  }, 60_000);

  test("keeps a sheet whose cells all sit inside the limits as it is", async () => {
    const result = await prepare(await workbookReaching("AX500"));

    expect(result.type).toBe("prepared");
    if (result.type !== "prepared") throw new Error("Expected a prepared workbook");
    expect(result.truncated).toBe(false);
    const archive = await JSZip.loadAsync(result.bytes);
    const sheet = new DOMParser().parseFromString(
      await archive.file("xl/custom.xml")!.async("string"),
      "application/xml",
    );
    expect(sheet.querySelector('c[r="AX500"] v')?.textContent).toBe("9");
  }, 60_000);
});
