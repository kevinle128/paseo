// Ported from t3code (MIT), scripts/scenarios/docx-follows-a-bookmark-chosen-during-layout.e2e.ts @ 5769aab5. See ../../../src/file-panels/preview/LICENSE.t3code
import JSZip from "jszip";

const MIB = 1024 * 1024;

function documentArchive(firstLine?: string): JSZip {
  const opening =
    (firstLine ? `<w:p><w:r><w:t>${firstLine}</w:t></w:r></w:p>` : "") +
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
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${opening}${chapters}${appendix}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`,
    );
}

/**
 * A 21 page document: an "Appendix" link to a bookmark, 19 chapters that each start a page, and
 * the appendix on page 21. `firstLine` adds a paragraph above the link.
 */
export async function documentWithContents(firstLine?: string): Promise<Uint8Array> {
  return documentArchive(firstLine).generateAsync({ type: "uint8array" });
}

/**
 * The same document plus seven 7.5 MiB parts of zeros, about 52.5 MiB in all. Each part passes as
 * media under the 8 MiB limit of one part, and the seventh pushes the expanded total past 50 MiB,
 * so the archive stops at the total limit.
 */
export async function oversizedDocument(): Promise<Uint8Array> {
  const archive = documentArchive();
  for (let index = 1; index <= 7; index += 1) {
    archive.file(`word/padding-${index}.bin`, new Uint8Array(7.5 * MIB));
  }
  return archive.generateAsync({ type: "uint8array", compression: "STORE" });
}
