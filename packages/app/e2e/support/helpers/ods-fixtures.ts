// Ported from t3code (MIT), scripts/scenarios/ods-select-all-copies-offscreen-cells.e2e.ts and ods-time-cell-shows-its-value.e2e.ts @ 5769aab5. See ../../../src/file-panels/preview/LICENSE.t3code
import JSZip from "jszip";

const MIB = 1024 * 1024;

const MIMETYPE = "application/vnd.oasis.opendocument.spreadsheet";

const ODS_NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';

const odsContent = (rows: string) =>
  `<office:document-content ${ODS_NS} office:version="1.2"><office:body><office:spreadsheet><table:table table:name="Sheet1">${rows}</table:table></office:spreadsheet></office:body></office:document-content>`;

const stringRow = (value: string) =>
  `<table:table-row><table:table-cell office:value-type="string"><text:p>${value}</text:p></table:table-cell></table:table-row>`;

/**
 * 150 one-column rows: "Shipment 1" to "Shipment 147", a float shown as -12.50, the string +3, and
 * "Final shipment". Rows 33 to 150 are not in the first page that the window gets.
 */
export async function shipmentsOds(): Promise<Uint8Array> {
  const rows = Array.from({ length: 150 }, (_, index) => {
    if (index === 147)
      return '<table:table-row><table:table-cell office:value-type="float" office:value="-12.50"><text:p>-12.50</text:p></table:table-cell></table:table-row>';
    if (index === 148) return stringRow("+3");
    return stringRow(index === 149 ? "Final shipment" : `Shipment ${index + 1}`);
  });
  return new JSZip()
    .file("mimetype", MIMETYPE, { compression: "STORE" })
    .file("content.xml", odsContent(rows.join("")))
    .generateAsync({ type: "uint8array" });
}

// A valid ODS whose only cell is typed time with no optional <text:p> display paragraph.
export const TIME_ONLY_ODS =
  "UEsDBAoAAAAAACdXbl2FbDmKLgAAAC4AAAAIAAAAbWltZXR5cGVhcHBsaWNhdGlvbi92bmQub2FzaXMub3BlbmRvY3VtZW50LnNwcmVhZHNoZWV0UEsDBAoAAAAAACdXbl0AAAAAAAAAAAAAAAAJAAAATUVUQS1JTkYvUEsDBAoAAAAIACdXbl3Rr5gOtgAAAHABAAAVAAAATUVUQS1JTkYvbWFuaWZlc3QueG1sjZDRCsIwDEV/ZeR9q+KLlFXf/AL9gNJmWmjTsmZj+3ur4JyI4FtCcu+5SXucgq9G7LOLpGDbbKBCMtE6uiq4nE/1Ho6HNmhyHWaWr6IqMspLq2DoSUadXZakA2bJRsaEZKMZAhLLz335BC3dir+DFa1zHuui7uf3bjd4XyfNNwViZRHQOl3znFCBTsk7o7lYipFs88zVrOM0OfWobb4hMoj/iSYSP+Tlmh9sxonFY1xcxdfbDndQSwMECgAAAAgAJ1duXZwajlHfAAAACgIAAAsAAABjb250ZW50LnhtbI2RwWrDMAyGXyXo7sUjl2Hi9DZ6GQzaPYDrKKvBkULsbO3bz423kLANerEt6f/0S7jeXXpffOAYHJOGxwcJBZLl1tG7hrfjs3iCXVNz1zmLqmU79UhRWKaY7iLBFFSuaphGUmyCC4pMj0FFq3hA+qHUWq1mq5yJ5uTvxmfxhsZLvBtO2sx+T7HavIJlzxO31yUIw4imDWfE2NTZfT6L/L7ZaTicXRcDbARi5M9twqL3i7PxE4p4HRIdXY/LSLdAzFUNr0dZ7Sv5IuUByqYuf3VfZ1L018jlZqnyn69svgBQSwECFAAKAAAAAAAnV25dhWw5ii4AAAAuAAAACAAAAAAAAAAAAAAAAAAAAAAAbWltZXR5cGVQSwECFAAKAAAAAAAnV25dAAAAAAAAAAAAAAAACQAAAAAAAAAAABAAAABUAAAATUVUQS1JTkYvUEsBAhQACgAAAAgAJ1duXdGvmA62AAAAcAEAABUAAAAAAAAAAAAAAAAAewAAAE1FVEEtSU5GL21hbmlmZXN0LnhtbFBLAQIUAAoAAAAIACdXbl2cGo5R3wAAAAoCAAALAAAAAAAAAAAAAAAAAGQBAABjb250ZW50LnhtbFBLBQYAAAAABAAEAOkAAABsAgAAAAA=";

function cellArchive(value: string): JSZip {
  return new JSZip()
    .file("mimetype", MIMETYPE, { compression: "STORE" })
    .file("content.xml", odsContent(stringRow(value)));
}

/** A one-cell workbook. Callers pass plain letters and spaces only. */
export async function cellOds(value: string): Promise<Uint8Array> {
  return cellArchive(value).generateAsync({ type: "uint8array" });
}

/**
 * A one-cell workbook plus 51 MiB of zeros in a part that is not XML, so the file is over the
 * 50 MiB cap and, once loaded anyway, the expanded total stops the archive.
 */
export async function oversizedOds(): Promise<Uint8Array> {
  return cellArchive("Large")
    .file("Pictures/pad.bin", new Uint8Array(51 * MIB))
    .generateAsync({ type: "uint8array", compression: "STORE" });
}
