// Ported from t3code (MIT), scripts/scenarios/xlsx-*.e2e.ts @ 5769aab5. See ../../../src/file-panels/preview/LICENSE.t3code
import { randomBytes } from "node:crypto";
import JSZip from "jszip";

const MIB = 1024 * 1024;
const RELATIONSHIPS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const SHEETS = ["Overview", "Actuals", "Forecast"];

function threeSheetArchive(
  options: { hiddenForecast?: boolean; reading?: boolean; overview?: number } = {},
): JSZip {
  const archive = new JSZip();
  const sheets = SHEETS.map(
    (name, index) =>
      `<sheet ${options.hiddenForecast && name === "Forecast" ? 'state="hidden" ' : ""}name="${name}" sheetId="${index + 1}" r:id="sheet${index + 1}"/>`,
  ).join("");
  archive.file(
    "xl/workbook.xml",
    `<workbook xmlns:r="${RELATIONSHIPS}"><sheets>${sheets}</sheets></workbook>`,
  );
  const relationships = SHEETS.map(
    (_, index) =>
      `<Relationship Id="sheet${index + 1}" Type="${RELATIONSHIPS}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
  ).join("");
  archive.file("xl/_rels/workbook.xml.rels", `<Relationships>${relationships}</Relationships>`);
  for (const [index] of SHEETS.entries()) {
    // The reading sheet has a far cell, so a selection can travel to row 200 and column D.
    const far =
      options.reading && index === 0 ? '<row r="200"><c r="D200"><v>200</v></c></row>' : "";
    archive.file(
      `xl/worksheets/sheet${index + 1}.xml`,
      `<worksheet><sheetData><row r="1"><c r="A1"><v>${index === 0 ? (options.overview ?? 1) : index + 1}</v></c></row>${far}</sheetData></worksheet>`,
    );
  }
  return archive;
}

/** Sheets Overview, Actuals and Forecast; A1 of each holds 1, 2 and 3. `overview` sets A1 of Overview. */
export function threeSheetWorkbook(overview = 1): Promise<Uint8Array> {
  return threeSheetArchive({ overview }).generateAsync({ type: "uint8array" });
}

/** The same workbook saved with Forecast hidden, so the tabs wrap from Actuals to Overview. */
export function hiddenForecastWorkbook(): Promise<Uint8Array> {
  return threeSheetArchive({ hiddenForecast: true }).generateAsync({ type: "uint8array" });
}

/** The three sheets, where Overview also holds D200: a selection there needs scrolling. */
export function readingPositionWorkbook(): Promise<Uint8Array> {
  return threeSheetArchive({ reading: true }).generateAsync({ type: "uint8array" });
}

/** Sheet Budget with column B hidden and B2:C2 merged; C3 holds 42. */
export function mergedBudgetWorkbook(): Promise<Uint8Array> {
  return new JSZip()
    .file(
      "xl/workbook.xml",
      `<workbook xmlns:r="${RELATIONSHIPS}"><sheets><sheet name="Budget" sheetId="1" r:id="sheet1"/></sheets></workbook>`,
    )
    .file(
      "xl/_rels/workbook.xml.rels",
      `<Relationships><Relationship Id="sheet1" Type="${RELATIONSHIPS}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    )
    .file(
      "xl/worksheets/sheet1.xml",
      `<worksheet><cols><col min="2" max="2" hidden="1" width="12" customWidth="1"/></cols>
        <sheetData>
          <row r="2"><c r="B2" t="inlineStr"><is><t>Plan</t></is></c></row>
          <row r="3"><c r="C3"><v>42</v></c></row>
        </sheetData>
        <mergeCells count="1"><mergeCell ref="B2:C2"/></mergeCells>
      </worksheet>`,
    )
    .generateAsync({ type: "uint8array" });
}

/** Sheet Budget with column A hidden, A1:B1 merged, and a link in C1 that goes to the merge. */
export function linkedMergeWorkbook(): Promise<Uint8Array> {
  return new JSZip()
    .file(
      "xl/workbook.xml",
      `<workbook xmlns:r="${RELATIONSHIPS}"><sheets><sheet name="Budget" sheetId="1" r:id="sheet1"/></sheets></workbook>`,
    )
    .file(
      "xl/_rels/workbook.xml.rels",
      `<Relationships><Relationship Id="sheet1" Type="${RELATIONSHIPS}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    )
    .file(
      "xl/worksheets/sheet1.xml",
      `<worksheet><cols><col min="1" max="1" hidden="1" width="12" customWidth="1"/></cols>
        <sheetData>
          <row r="1"><c r="A1" t="inlineStr"><is><t>Plan</t></is></c><c r="C1" t="inlineStr"><is><t>Go to plan</t></is></c></row>
          <row r="2"><c r="B2"><v>42</v></c></row>
        </sheetData>
        <mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>
        <hyperlinks><hyperlink ref="C1" location="Budget!A1" display="Go to plan"/></hyperlinks>
      </worksheet>`,
    )
    .generateAsync({ type: "uint8array" });
}

/**
 * The three sheets plus 51 MiB of random bytes stored as a media part, so the file is just past
 * the 50 MiB read cap. The part is under the limit of one part, and random bytes cannot hit the
 * expansion ratio check.
 */
export function oversizedWorkbook(): Promise<Uint8Array> {
  return threeSheetArchive()
    .file("xl/media/padding.bin", randomBytes(51 * MIB))
    .generateAsync({ type: "uint8array", compression: "STORE" });
}
