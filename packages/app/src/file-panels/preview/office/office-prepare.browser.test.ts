import JSZip from "jszip";
import { describe, expect, test } from "vitest";
import { ensurePreviewEngines } from "../../../file-preview/engines/preview-engines";
import { ZipError } from "../zip/zip-error";
import { prepareOffice, WORD_LIMITS } from "./office-archive";
import type { OfficePrepareResult } from "./office-prepare-protocol";

const NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_REL = "http://schemas.openxmlformats.org/package/2006/relationships";

describe("Word archive limits", () => {
  test("an archive with too many entries is refused, even when its end record understates them", async () => {
    const archive = new JSZip();
    for (let index = 0; index < 4096; index += 1) archive.file(`entry-${index}.txt`, "");
    const bytes = await archive.generateAsync({ type: "arraybuffer" });

    const first = await prepareOffice(bytes, "docx").catch((error: unknown) => error);

    expect(first).toBeInstanceOf(ZipError);
    expect(first).toMatchObject({ code: "archiveTooManyEntries" });
    expect((first as ZipError).message).toContain("2,048 entries");

    // The central directory records are counted too, so a lying end record cannot hide them.
    const view = new DataView(bytes);
    view.setUint16(bytes.byteLength - 22 + 8, 1, true);
    view.setUint16(bytes.byteLength - 22 + 10, 1, true);
    const second = await prepareOffice(bytes, "docx").catch((error: unknown) => error);

    expect(second).toBeInstanceOf(ZipError);
    expect(second).toMatchObject({ code: "archiveTooManyEntries" });
  });

  test("the prepare worker keeps the first part of a 200,000 paragraph body and says so", async () => {
    const body = "<w:p><w:r><w:t>x</w:t></w:r></w:p>".repeat(200_000);
    const section =
      '<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="1440" w:left="1440" w:bottom="1440" w:right="1440"/></w:sectPr>';
    const archive = new JSZip();
    archive.file(
      "word/document.xml",
      `<w:document xmlns:w="${NS}"><w:body>${body}${section}</w:body></w:document>`,
    );
    const file = await archive.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });

    const engines = await ensurePreviewEngines();
    const worker = new Worker(engines.urls.officePrepareWorker, { type: "module" });
    let result: OfficePrepareResult;
    try {
      result = await new Promise<OfficePrepareResult>((resolve, reject) => {
        worker.addEventListener(
          "message",
          (event: MessageEvent<OfficePrepareResult>) => resolve(event.data),
          { once: true },
        );
        worker.addEventListener("error", (event) => reject(new Error(event.message)), {
          once: true,
        });
        worker.postMessage({ type: "open", kind: "docx", bytes: file }, [file]);
      });
    } finally {
      worker.terminate();
    }

    expect(result.type).toBe("prepared");
    if (result.type !== "prepared") throw new Error("Expected a prepared Word document");
    expect(result.truncated).toBe(true);

    const markup = await (
      await JSZip.loadAsync(result.bytes)
    )
      .file("word/document.xml")!
      .async("string");
    const parsed = new DOMParser().parseFromString(markup, "application/xml");
    expect(parsed.querySelector("parsererror")).toBeNull();
    const bodies = parsed.getElementsByTagNameNS("*", "body");
    expect(bodies).toHaveLength(1);
    const kept = bodies[0]!.lastElementChild!;
    // The last element stays the real section, so the page keeps its landscape size.
    expect(kept.localName).toBe("sectPr");
    const size = kept.getElementsByTagNameNS("*", "pgSz")[0]!;
    expect(size.getAttributeNS(kept.namespaceURI, "w")).toBe("16838");
    expect(size.getAttributeNS(kept.namespaceURI, "orient")).toBe("landscape");
    expect(markup.length).toBeLessThan(body.length);
    expect(markup.length).toBeLessThanOrEqual(WORD_LIMITS.bodyBytes);
    expect(markup.match(/<(?![!?/])/g)!.length).toBeLessThanOrEqual(WORD_LIMITS.bodyTags);
  }, 60_000);
});

const text = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;

/** A Word package whose parts are all within limits, in the shape one authoring tool writes. */
async function ordinaryPackage(
  scenario: "ordinary parts" | "python-docx package" | "default template styles",
) {
  const archive = new JSZip();
  archive.file(
    "_rels/.rels",
    `<Relationships><Relationship Id="doc" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  if (scenario === "python-docx package") {
    archive.file(
      "_rels/.rels",
      `<Relationships xmlns="${PACKAGE_REL}"><Relationship Id="doc" Type="${REL}/officeDocument" Target="word/document.xml"/><Relationship Id="thumbnail" Type="${PACKAGE_REL}/metadata/thumbnail" Target="docProps/thumbnail.jpeg"/><Relationship Id="core" Type="${PACKAGE_REL}/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="app" Type="${REL}/extended-properties" Target="docProps/app.xml"/><Relationship Id="custom" Type="${REL}/custom-properties" Target="docProps/custom.xml"/><Relationship Id="signature" Type="${PACKAGE_REL}/digital-signature/origin" Target="_xmlsignatures/origin.sigs"/></Relationships>`,
    );
    archive.file(
      "[Content_Types].xml",
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="sigs" ContentType="application/vnd.openxmlformats-package.digital-signature-origin"/></Types>',
    );
    archive.file(
      "docProps/thumbnail.jpeg",
      new Uint8Array([255, 216, 255, 224, 0, 16, 74, 70, 73, 70]),
    );
    archive.file("_xmlsignatures/origin.sigs", new Uint8Array());
    for (const part of ["core", "app", "custom"])
      archive.file(`docProps/${part}.xml`, '<properties xmlns="urn:properties"/>');
  }
  const ordinary = scenario === "ordinary parts";
  archive.file(
    "word/document.xml",
    `<w:document xmlns:w="${NS}" xmlns:r="${REL}"><w:body>${text("ordinary body")}<w:p><w:pPr><w:pStyle w:val="s19"/></w:pPr><w:r><w:t>styled body</w:t>${ordinary ? '<w:footnoteReference w:id="1"/><w:footnoteReference w:id="1"/><w:endnoteReference w:id="1"/><w:commentReference w:id="1"/>' : ""}</w:r></w:p><w:sectPr>${ordinary ? '<w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/>' : ""}</w:sectPr></w:body></w:document>`,
  );
  const roles = ["header", "footer", "footnotes", "endnotes", "comments", "fontTable", "styles"];
  const relationships = (extra: string) =>
    `<Relationships>${roles
      .map((role) => `<Relationship Id="${role}" Type="${REL}/${role}" Target="${role}.xml"/>`)
      .join("")}${extra}</Relationships>`;
  archive.file("word/_rels/document.xml.rels", relationships(""));
  for (const [role, root] of [
    ["header", "hdr"],
    ["footer", "ftr"],
  ])
    archive.file(
      `word/${role}.xml`,
      `<w:${root} xmlns:w="${NS}">${text(`${role} retained`)}</w:${root}>`,
    );
  for (const role of ["footnotes", "endnotes", "comments"])
    archive.file(
      `word/${role}.xml`,
      `<w:${role} xmlns:w="${NS}"><w:${role.slice(0, -1)} w:id="1" w:author="reviewer" w:date="2026-10-01T00:00:00Z">${text(`${role} retained`)}</w:${role.slice(0, -1)}></w:${role}>`,
    );
  archive.file(
    "word/fontTable.xml",
    `<w:fonts xmlns:w="${NS}"><w:font w:name="unused"/></w:fonts>`,
  );
  archive.file(
    "word/styles.xml",
    `<w:styles xmlns:w="${NS}"><w:docDefaults/><w:style w:type="paragraph" w:styleId="base"><w:rPr><w:b/></w:rPr></w:style>${Array.from({ length: 20 }, (_, index) => `<w:style w:styleId="s${index}" w:type="paragraph"><w:rPr><w:color w:val="123456"/></w:rPr></w:style>`).join("")}</w:styles>`,
  );
  if (scenario === "default template styles") {
    const heading =
      '<w:style w:type="paragraph" w:styleId="s19"><w:basedOn w:val="Normal"/><w:link w:val="HeadingChar"/><w:pPr><w:spacing w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/><w:color w:val="123456"/></w:rPr></w:style>';
    const conditions = [
      "wholeTable",
      "firstRow",
      "lastRow",
      "firstCol",
      "lastCol",
      "band1Horz",
      "band2Horz",
      "band1Vert",
      "band2Vert",
    ];
    const paragraphStyles = Array.from(
      { length: 61 },
      (_, index) =>
        `<w:style w:type="paragraph" w:styleId="p${index}"><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="120"/></w:pPr><w:rPr><w:color w:val="123456"/></w:rPr></w:style>`,
    ).join("");
    const tableStyles = Array.from(
      { length: 100 },
      (_, index) =>
        `<w:style w:type="table" w:styleId="Table${index}">${index ? '<w:basedOn w:val="Table0"/>' : ""}<w:tblPr><w:tblCellMar><w:top w:w="0"/><w:left w:w="108"/><w:bottom w:w="0"/><w:right w:w="108"/></w:tblCellMar></w:tblPr>${conditions.map((type) => `<w:tblStylePr w:type="${type}"><w:pPr><w:spacing w:after="0"/></w:pPr><w:rPr><w:b/><w:color w:val="123456"/></w:rPr><w:tcPr><w:shd w:fill="D9E2F3"/></w:tcPr></w:tblStylePr>`).join("")}</w:style>`,
    ).join("");
    const latent = Array.from(
      { length: 276 },
      (_, index) => `<w:lsdException w:name="latent ${index}" w:semiHidden="0" w:uiPriority="99"/>`,
    ).join("");
    archive.file(
      "word/styles.xml",
      `<w:styles xmlns:w="${NS}"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:latentStyles>${latent}</w:latentStyles><w:style w:type="paragraph" w:styleId="Normal"/><w:style w:type="character" w:styleId="HeadingChar"><w:rPr><w:b/></w:rPr></w:style>${heading}${paragraphStyles}${tableStyles}</w:styles>`,
    );
    archive.file(
      "word/_rels/document.xml.rels",
      relationships(
        `<Relationship Id="numbering" Type="${REL}/numbering" Target="numbering.xml"/>`,
      ),
    );
    archive.file(
      "word/numbering.xml",
      `<w:numbering xmlns:w="${NS}">${Array.from({ length: 9 }, (_, index) => `<w:abstractNum w:abstractNumId="${index}"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="720"/></w:tabs><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="${index + 1}"><w:abstractNumId w:val="${index}"/></w:num>`).join("")}</w:numbering>`,
    );
    const document = await archive.file("word/document.xml")!.async("string");
    archive.file(
      "word/document.xml",
      document.replace(
        "<w:sectPr>",
        '<w:tbl><w:tblPr><w:tblStyle w:val="Table99"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>styled cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:sectPr>',
      ),
    );
  }
  return archive.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
}

describe("Word packages within the limits", () => {
  test.each(["ordinary parts", "python-docx package", "default template styles"] as const)(
    "a %s package keeps its body, styles and notes whole",
    async (scenario) => {
      const prepared = await prepareOffice(await ordinaryPackage(scenario), "docx");

      expect(prepared.truncated).toBe(false);
      const bounded = await JSZip.loadAsync(prepared.bytes);
      const markup = await bounded.file("word/document.xml")!.async("string");
      expect(markup).toContain("ordinary body");
      expect(markup).toContain("styled body");
      expect(bounded.file("word/styles.xml")).not.toBeNull();
      if (scenario === "default template styles") {
        expect(markup).toContain("styled cell");
        expect(await bounded.file("word/styles.xml")!.async("string")).toContain(
          'w:styleId="Table99"',
        );
      }
      if (scenario === "ordinary parts") {
        expect(markup).toMatch(/<w:headerReference/);
        expect(markup).toMatch(/<w:footerReference/);
        for (const role of ["header", "footer", "footnotes", "endnotes", "comments"])
          expect(await bounded.file(`word/${role}.xml`)!.async("string")).toContain(
            `${role} retained`,
          );
      }
    },
  );
});
