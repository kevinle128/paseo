// Ported from t3code (MIT), scripts/scenarios/odt-*.e2e.ts @ 5769aab5. See ../../../src/file-panels/preview/LICENSE.t3code
import JSZip from "jszip";

const MIB = 1024 * 1024;

const MIMETYPE = "application/vnd.oasis.opendocument.text";

const ODF_NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';

const odtContent = (body: string) =>
  `<office:document-content ${ODF_NS}><office:body><office:text>${body}</office:text></office:body></office:document-content>`;

/** A 2 by 2 table stored the compact way ODF allows: one row repeated twice, one cell repeated twice. */
export async function repeatedTableOdt(): Promise<Uint8Array> {
  const cell =
    '<table:table-cell table:number-columns-repeated="2"><text:p>Approved</text:p></table:table-cell>';
  return new JSZip()
    .file("mimetype", MIMETYPE, { compression: "STORE" })
    .file(
      "content.xml",
      `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3"><office:body><office:text><table:table table:name="Decisions"><table:table-column table:number-columns-repeated="2"/><table:table-row table:number-rows-repeated="2">${cell}</table:table-row></table:table></office:text></office:body></office:document-content>`,
    )
    .generateAsync({ type: "uint8array" });
}

/** A numbered list whose level one uses uppercase Roman numerals. */
export async function romanListOdt(): Promise<Uint8Array> {
  return new JSZip()
    .file("mimetype", MIMETYPE, { compression: "STORE" })
    .file(
      "content.xml",
      `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
          xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
          xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3">
          <office:automatic-styles><text:list-style style:name="Roman">
            <text:list-level-style-number text:level="1" style:num-format="I" style:num-suffix="."/>
          </text:list-style></office:automatic-styles>
          <office:body><office:text><text:list text:style-name="Roman">
            <text:list-item><text:p>Prepare the site</text:p></text:list-item>
            <text:list-item><text:p>Inspect the result</text:p></text:list-item>
          </text:list></office:text></office:body>
        </office:document-content>`,
    )
    .generateAsync({ type: "uint8array" });
}

/** A numbered list whose first item starts at 4. */
export async function listStartOdt(): Promise<Uint8Array> {
  return new JSZip()
    .file("mimetype", MIMETYPE, { compression: "STORE" })
    .file(
      "content.xml",
      `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.3">
        <office:automatic-styles><text:list-style style:name="Steps"><text:list-level-style-number text:level="1" style:num-format="1"/></text:list-style></office:automatic-styles>
        <office:body><office:text><text:list text:style-name="Steps">
          <text:list-item text:start-value="4"><text:p>Review the draft</text:p></text:list-item>
          <text:list-item><text:p>Send the draft</text:p></text:list-item>
        </text:list></office:text></office:body>
      </office:document-content>`,
    )
    .generateAsync({ type: "uint8array" });
}

function textArchive(line: string): JSZip {
  return new JSZip()
    .file("mimetype", MIMETYPE, { compression: "STORE" })
    .file("content.xml", odtContent(`<text:p>${line}</text:p>`));
}

/** A one-paragraph document. Callers pass plain letters and spaces only. */
export async function textOdt(line: string): Promise<Uint8Array> {
  return textArchive(line).generateAsync({ type: "uint8array" });
}

/**
 * A one-paragraph document plus 51 MiB of zeros in a part that is not XML, so the file is over the
 * 50 MiB cap and, once loaded anyway, the expanded total stops the archive.
 */
export async function oversizedOdt(): Promise<Uint8Array> {
  return textArchive("Large")
    .file("Pictures/pad.bin", new Uint8Array(51 * MIB))
    .generateAsync({ type: "uint8array", compression: "STORE" });
}
