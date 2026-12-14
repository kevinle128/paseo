// Ported from t3code (MIT), apps/web/src/components/files/FilePreviewPanel.test.ts @ 5769aab5. See ../LICENSE.t3code
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { openDocument } from "./open-document";

const ODS_NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';
const odsContent = (tables: string, styles = "") =>
  `<office:document-content ${ODS_NS}><office:automatic-styles>${styles}</office:automatic-styles><office:body><office:spreadsheet>${tables}</office:spreadsheet></office:body></office:document-content>`;
const workbook = (content: string) => openDocument(new JSZip().file("content.xml", content), "ods");
const row = (...cells: string[]) => `<table:table-row>${cells.join("")}</table:table-row>`;
const cell = (value: string) =>
  `<table:table-cell office:value-type="string"><text:p>${value}</text:p></table:table-cell>`;
const sheet = (rows: string) => `<table:table table:name="Sheet1">${rows}</table:table>`;
const HIDE_STYLE =
  '<style:style style:name="ta2" style:family="table"><style:table-properties table:display="false"/></style:style>';

describe("OpenDocument spreadsheet", () => {
  it("bounds repeated OpenDocument spreadsheet cells and keeps sheet names and values", async () => {
    const result = await workbook(
      odsContent(
        '<table:table table:name="Budget"><table:table-row table:number-rows-repeated="999999999"><table:table-cell table:number-columns-repeated="999999999"><text:p>Research<text:s text:c="0"/> &amp; design</text:p></table:table-cell></table:table-row></table:table>',
      ),
    );
    expect(result.type).toBe("ods");
    expect(result.sheets[0]!.name).toBe("Budget");
    expect(result.sheets[0]!.truncated).toBe(true);
    expect(result.sheets[0]!.rows).toHaveLength(500);
    expect(result.sheets[0]!.rows[0]).toHaveLength(50);
    expect(result.sheets[0]!.rows[0]![0]).toBe("Research & design");
  });

  it.each([
    [
      "a zero column repeat",
      '<table:table-cell table:number-columns-repeated="0"><text:p>A</text:p></table:table-cell>',
    ],
    [
      "an empty space count",
      '<table:table-cell><text:p>A<text:s text:c=""/>B</text:p></table:table-cell>',
    ],
    [
      "a negative space count",
      '<table:table-cell><text:p>A<text:s text:c="-1"/>B</text:p></table:table-cell>',
    ],
  ])("refuses %s", async (_name, invalidCell) => {
    await expect(
      workbook(odsContent(`<table:table table:name="Budget">${row(invalidCell)}</table:table>`)),
    ).rejects.toMatchObject({ code: "repeatedContentInvalid" });
  });

  it("drops hidden sheets, rows and columns and keeps the sheet positions of the rest", async () => {
    const result = await workbook(
      odsContent(
        `<table:table table:name="Secret" table:style-name="ta2">${row(cell("hidden"))}</table:table><table:table table:name="Data"><table:table-column/><table:table-column table:visibility="collapse"/><table:table-column/>${row(cell("A"), cell("B"), cell("C"))}<table:table-row table:visibility="filter">${cell("X")}</table:table-row>${row(cell("D"), cell("E"), cell("F"))}</table:table>`,
        HIDE_STYLE,
      ),
    );
    expect(result.sheets).toHaveLength(1);
    const data = result.sheets[0]!;
    expect(data.name).toBe("Data");
    expect(data.rows).toEqual([
      ["A", "C"],
      ["D", "F"],
    ]);
    expect(data.rowIndexes).toEqual([0, 2]);
    expect(data.columnIndexes?.slice(0, 2)).toEqual([0, 2]);
    expect(data.columns).toBe(2);
    expect(data.truncated).toBe(false);
    const json = JSON.stringify(result);
    expect(json).not.toContain("hidden");
    expect(json).not.toContain('"B"');
    expect(json).not.toContain('"X"');
  });

  it("drops the rows and columns of collapsed groups, also nested, and keeps sheet positions", async () => {
    const result = await workbook(
      odsContent(
        `<table:table table:name="Data"><table:table-header-columns><table:table-column/></table:table-header-columns><table:table-column-group table:display="false"><table:table-column/><table:table-column-group><table:table-column/></table:table-column-group></table:table-column-group><table:table-columns><table:table-column/></table:table-columns><table:table-header-rows>${row(cell("A"), cell("B"), cell("C"), cell("D"))}</table:table-header-rows><table:table-row-group><table:table-row-group table:display="false">${row(cell("X"), cell("X"), cell("X"), cell("X"))}</table:table-row-group><table:table-rows>${row(cell("E"), cell("F"), cell("G"), cell("H"))}</table:table-rows></table:table-row-group></table:table>`,
      ),
    );
    const data = result.sheets[0]!;
    expect(data.rows).toEqual([
      ["A", "D"],
      ["E", "H"],
    ]);
    expect(data.rowIndexes).toEqual([0, 2]);
    expect(data.columnIndexes?.slice(0, 2)).toEqual([0, 3]);
    expect(JSON.stringify(result)).not.toContain('"X"');
  });

  it("ignores the rows and columns of tables nested in cells or embedded documents", async () => {
    const inner = '<table:table-cell office:value-type="float" office:value="9"/>';
    const nestedText = `<table:table table:name="Text">${row(cell("NestedText"))}</table:table>`;
    const nested = `<table:table table:name="Inner"><table:table-column table:visibility="collapse"/><table:table-column table:visibility="collapse"/>${row(inner)}${row(inner)}</table:table>`;
    const result = await workbook(
      odsContent(
        `<table:table table:name="Data"><table:table-shapes><draw:frame><draw:object><office:document><office:body><office:spreadsheet>${nested}</office:spreadsheet></office:body></office:document></draw:object></draw:frame></table:table-shapes><table:table-column/><table:table-column/><table:table-column/>${row(cell("A"), `<table:table-cell>${nested}</table:table-cell>`, `<table:table-cell office:value-type="float" office:value="7">${nestedText}</table:table-cell>`, cell("C"))}</table:table>`,
      ),
    );
    const data = result.sheets[0]!;
    expect(data.rows).toEqual([["A", "", "7", "C"]]);
    expect(JSON.stringify(result)).not.toContain("NestedText");
    expect(data.columnIndexes).toBeUndefined();
    expect(data.rowIndexes).toBeUndefined();
  });

  it("shows a typed value when a cell has no display paragraph, and nothing when its paragraph is empty", async () => {
    const result = await workbook(
      odsContent(
        sheet(
          row('<table:table-cell office:value-type="time" office:time-value="PT03H30M00S"/>') +
            row(
              '<table:table-cell office:value-type="float" office:value="5"><text:p/></table:table-cell>',
              cell("x"),
            ),
        ),
      ),
    );
    expect(result.sheets[0]!.rows).toEqual([["PT03H30M00S"], ["", "x"]]);
  });

  it("keeps cell text only: no formula, link target, drawing or comment", async () => {
    const result = await workbook(
      odsContent(
        sheet(
          row(
            '<table:table-cell table:formula="of:=WEBSERVICE(&quot;https://example.com/f&quot;)" office:value-type="float" office:value="3"><text:p>3</text:p></table:table-cell>',
            '<table:table-cell office:value-type="string"><text:p>See <text:a xlink:href="https://example.com/l">site</text:a></text:p></table:table-cell>',
            '<table:table-cell office:value-type="string"><office:annotation><text:p>secret</text:p></office:annotation><text:p>Visible<draw:frame><draw:text-box><text:p>Box</text:p></draw:text-box></draw:frame></text:p><draw:frame><draw:object xlink:href="./Object 1"/></draw:frame></table:table-cell>',
          ),
        ),
      ),
    );
    expect(result.sheets[0]!.rows).toEqual([["3", "See site", "Visible"]]);
    const json = JSON.stringify(result);
    for (const dropped of ["example.com", "WEBSERVICE", "secret", "Box", "Object 1"])
      expect(json).not.toContain(dropped);
  });

  it("marks signed numbers so that a copy keeps them as numbers", async () => {
    const result = await workbook(
      odsContent(
        sheet(
          row(
            '<table:table-cell office:value-type="float" office:value="-12.5"><text:p>-12.50</text:p></table:table-cell>',
          ) + row(cell("+3")),
        ),
      ),
    );
    expect(result.sheets[0]!.signedNumberColumns).toEqual({ 0: [0] });
  });

  it.each([
    ["the literal false", "false"],
    ["the schema form 0", "0"],
    ["false with spaces and capitals", " False "],
  ])("drops a sheet whose table style is hidden with %s", async (_name, display) => {
    const style = `<style:style style:name="ta2" style:family="table"><style:table-properties table:display="${display}"/></style:style>`;
    const result = await workbook(
      odsContent(
        `<table:table table:name="Secret" table:style-name="ta2">${row(cell("hidden"))}</table:table>${sheet(row(cell("shown")))}`,
        style,
      ),
    );
    expect(result.sheets.map((entry) => entry.name)).toEqual(["Sheet1"]);
    expect(JSON.stringify(result)).not.toContain("hidden");
  });

  it("drops a sheet hidden by a style of styles.xml, also through a parent style", async () => {
    const archive = new JSZip()
      .file(
        "content.xml",
        odsContent(
          `<table:table table:name="Direct" table:style-name="ta9">${row(cell("direct"))}</table:table><table:table table:name="Inherited" table:style-name="ta8">${row(cell("inherited"))}</table:table>${sheet(row(cell("shown")))}`,
          '<style:style style:name="ta8" style:family="table" style:parent-style-name="Base"/>',
        ),
      )
      .file(
        "styles.xml",
        `<office:document-styles ${ODS_NS}><office:styles><style:style style:name="ta9" style:family="table"><style:table-properties table:display="false"/></style:style><style:style style:name="Base" style:family="table"><style:table-properties table:display="0"/></style:style></office:styles></office:document-styles>`,
      );
    const result = await openDocument(archive, "ods");
    expect(result.sheets.map((entry) => entry.name)).toEqual(["Sheet1"]);
    expect(JSON.stringify(result)).not.toMatch(/direct|inherited/);
  });

  it("fails a file whose styles.xml cannot be read, rather than show a sheet that may be hidden", async () => {
    const archive = new JSZip()
      .file("content.xml", odsContent(sheet(row(cell("a")))))
      .file("styles.xml", "<office:document-styles");
    await expect(openDocument(archive, "ods")).rejects.toMatchObject({ code: "xmlInvalid" });
  });

  it("takes only the direct tables of the spreadsheet as sheets", async () => {
    const dde =
      '<table:content-validations/><table:dde-links><table:dde-link><office:dde-source/><table:table table:name="Cache"><table:table-row><table:table-cell office:value-type="string"><text:p>cached</text:p></table:table-cell></table:table-row></table:table></table:dde-link></table:dde-links>';
    const result = await workbook(odsContent(dde + sheet(row(cell("shown")))));
    expect(result.sheets.map((entry) => entry.name)).toEqual(["Sheet1"]);
    expect(JSON.stringify(result)).not.toContain("cached");
    // Cached tables do not count toward the limit of 100 sheets.
    const many = Array.from({ length: 100 }, (_, i) => `<table:table table:name="S${i}"/>`).join(
      "",
    );
    await expect(workbook(odsContent(dde + many))).resolves.toMatchObject({ type: "ods" });
  });

  it("shows nothing for a numeric cell whose paragraph holds only an empty span", async () => {
    const result = await workbook(
      odsContent(
        sheet(
          row(
            '<table:table-cell office:value-type="float" office:value="5"><text:p><text:span/></text:p></table:table-cell>',
            cell("x"),
          ) + row('<table:table-cell office:value-type="float" office:value="7"/>', cell("y")),
        ),
      ),
    );
    // A cell with no paragraph at all shows its stored value.
    expect(result.sheets[0]!.rows).toEqual([
      ["", "x"],
      ["7", "y"],
    ]);
  });

  it("keeps exact labels after a huge hidden row repeat", async () => {
    const hidden =
      '<table:table-row table:visibility="collapse" table:number-rows-repeated="1000000000000000">';
    const result = await workbook(
      odsContent(sheet(`${hidden}${cell("skipped")}</table:table-row>${row(cell("after"))}`)),
    );
    expect(result.sheets[0]!.rows).toEqual([["after"]]);
    expect(result.sheets[0]!.rowIndexes).toEqual([1_000_000_000_000_000]);
  });

  it("fails when the running row position passes the safe integers", async () => {
    const hidden = `<table:table-row table:visibility="collapse" table:number-rows-repeated="${Number.MAX_SAFE_INTEGER}"><table:table-cell/></table:table-row>`;
    await expect(
      workbook(odsContent(sheet(`${hidden}${row(cell("after"))}`))),
    ).rejects.toMatchObject({
      code: "repeatedContentInvalid",
    });
  });

  it.each([
    ["no sheet", odsContent(""), "odsSheetCount"],
    [
      "101 sheets",
      odsContent(
        Array.from({ length: 101 }, (_, i) => `<table:table table:name="S${i}"/>`).join(""),
      ),
      "odsSheetCount",
    ],
    [
      "only a hidden sheet",
      odsContent(
        `<table:table table:name="Secret" table:style-name="ta2">${row(cell("hidden"))}</table:table>`,
        HIDE_STYLE,
      ),
      "odsSheetCount",
    ],
    [
      "a cell over 10,000 characters",
      odsContent(sheet(row(cell("a".repeat(10_001))))),
      "odsCellTooLarge",
    ],
    [
      "more than 8 MiB of text",
      odsContent(
        sheet(
          `<table:table-row table:number-rows-repeated="500"><table:table-cell table:number-columns-repeated="50"><text:p>${"a".repeat(400)}</text:p></table:table-cell></table:table-row>`,
        ),
      ),
      "odsTooMuchText",
    ],
  ])("throws a coded failure for %s", async (_name, content, code) => {
    await expect(workbook(content)).rejects.toMatchObject({ code });
  });
});
