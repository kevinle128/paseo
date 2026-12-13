// Ported from t3code (MIT), apps/web/src/components/files/FilePreviewPanel.test.ts @ 5769aab5. See ../LICENSE.t3code
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { openDocument } from "./open-document";

const ODF_NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';
const odtContent = (body: string) =>
  `<office:document-content ${ODF_NS}><office:body><office:text>${body}</office:text></office:body></office:document-content>`;

const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

// LibreOffice writes every index as the templates it was built from, then the built index.
const indexes = [
  "table-of-content",
  "illustration-index",
  "table-index",
  "object-index",
  "user-index",
  "alphabetical-index",
  "bibliography",
].map(
  (name) =>
    `<text:${name}><text:${name}-source><text:index-title-template>Index</text:index-title-template><text:${name}-entry-template><text:index-entry-text/><text:index-entry-span>: </text:index-entry-span><text:index-entry-page-number/></text:${name}-entry-template></text:${name}-source><text:index-body><text:index-title><text:p>Index</text:p></text:index-title><text:p>Field notes: 1</text:p></text:index-body></text:${name}>`,
);

describe("openDocument for text documents", () => {
  it("leaves ODT words without underline or strikethrough when their span turns them off", async () => {
    const archive = new JSZip().file(
      "content.xml",
      '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="P1" style:family="paragraph" style:parent-style-name="Standard"><style:text-properties style:text-line-through-style="solid" style:text-line-through-type="single" style:text-underline-style="solid" style:text-underline-width="auto" style:text-underline-color="font-color"/></style:style><style:style style:name="T1" style:family="text"><style:text-properties style:text-line-through-style="none" style:text-line-through-type="none" style:text-underline-style="none"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P1">Underlined <text:span text:style-name="T1">plain</text:span> end</text:p><text:p text:style-name="P1">Outer <text:span><text:span text:style-name="T1">nested</text:span></text:span></text:p><text:p text:style-name="P1">word<text:note text:id="ftn1" text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body><text:p>note</text:p></text:note-body></text:note></text:p></office:text></office:body></office:document-content>',
    );
    const result = await openDocument(archive, "odt");
    // Text decorations reach every descendant in CSS, so plain spans must sit outside <u> and <s> at any depth.
    expect(result.pages[0]!.html).toBe(
      "<p><u><s>Underlined </s></u><span>plain</span><u><s> end</s></u></p><p><u><s>Outer </s></u><span><span>nested</span></span></p><p><u><s>word</s></u><u><s><sup>1</sup></s></u></p><hr><p><sup>1</sup>note</p>",
    );
  });

  it("keeps ODT frame text out of the formatting of its paragraph, also through a link or its own span", async () => {
    const archive = new JSZip().file(
      "content.xml",
      '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:automatic-styles><style:style style:name="P2" style:family="paragraph"><style:text-properties fo:font-weight="bold"/></style:style><style:style style:name="T1" style:family="text"><style:text-properties fo:font-style="italic"/></style:style><style:style style:name="P1" style:family="paragraph" style:parent-style-name="Standard"><style:text-properties style:text-underline-style="solid" style:text-underline-width="auto" style:text-underline-color="font-color" fo:font-weight="bold"/></style:style><style:style style:name="fr1" style:family="graphic" style:parent-style-name="Frame"><style:graphic-properties style:vertical-pos="top" style:vertical-rel="paragraph-content" style:horizontal-pos="center" style:horizontal-rel="paragraph-content"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P1"><draw:frame draw:style-name="fr1" draw:name="Frame1" text:anchor-type="paragraph" svg:width="1.9689in" draw:z-index="0"><draw:text-box fo:min-height="0in"><text:p text:style-name="Frame_20_contents">Inside frame</text:p></draw:text-box></draw:frame>Bold intro tail</text:p><text:p text:style-name="P2">Bold <text:a xlink:type="simple" xlink:href="https://example.com/">link <draw:frame draw:name="F1" text:anchor-type="as-char" svg:width="1in"><draw:text-box><text:p text:style-name="Frame_20_contents">In link</text:p></draw:text-box></draw:frame> more</text:a></text:p><text:p text:style-name="P2">Bold <text:span text:style-name="T1"><draw:frame draw:name="F2" text:anchor-type="as-char" svg:width="1in"><draw:text-box><text:p text:style-name="Frame_20_contents">In span</text:p></draw:text-box></draw:frame></text:span> end</text:p></office:text></office:body></office:document-content>',
    );
    const result = await openDocument(archive, "odt");
    // Inside <strong> or <u>, the browser would rebuild them around the frame's own paragraph.
    expect(result.pages[0]!.html).toBe(
      "<p><p>Inside frame</p><strong><u>Bold intro tail</u></strong></p><p><strong>Bold link </strong><p>In link</p><strong> more</strong></p><p><strong>Bold </strong><span><p>In span</p></span><strong> end</strong></p>",
    );
  });

  it("keeps ODT frame text out of the formatting of the span it sits in", async () => {
    // Writer saves a text box anchored as a character inside the span of the text around it.
    const archive = new JSZip().file(
      "content.xml",
      '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="T1" style:family="text"><style:text-properties fo:font-style="italic" fo:font-weight="bold"/></style:style><style:style style:name="fr1" style:family="graphic" style:parent-style-name="Frame"><style:graphic-properties style:vertical-pos="top" style:vertical-rel="baseline"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Standard">Start <text:span text:style-name="T1">bold </text:span><text:span text:style-name="T1"><draw:frame draw:style-name="fr1" draw:name="Frame1" text:anchor-type="as-char" svg:width="2in" draw:z-index="0"><draw:text-box fo:min-height="0.3in"><text:p text:style-name="Standard">Inside frame</text:p></draw:text-box></draw:frame></text:span><text:span text:style-name="T1"><text:s/>after</text:span> end</text:p></office:text></office:body></office:document-content>',
    );
    const result = await openDocument(archive, "odt");
    // Inside <strong> or <em>, the browser would rebuild them around the frame's own paragraph.
    expect(result.pages[0]!.html).toBe(
      "<p>Start <span><strong><em>bold </em></strong></span><span><p>Inside frame</p></span><span><strong><em><span data-odf-whitespace> </span>after</em></strong></span> end</p>",
    );
  });

  it("continues ODT numbering past markerless nested lists", async () => {
    const ns =
      'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"';
    const style =
      '<text:list-style style:name="Numbered"><text:list-level-style-number text:level="1" text:start-value="2" style:num-format="1"/><text:list-level-style-number text:level="2" style:num-format="a"/></text:list-style>';
    const nested =
      "<text:list><text:list-item><text:p>Subitem</text:p></text:list-item></text:list>";
    const archive = new JSZip().file(
      "content.xml",
      `<office:document-content ${ns}><office:automatic-styles>${style}</office:automatic-styles><office:body><office:text>
        <text:list text:style-name="Numbered">
          <text:list-item>${nested}</text:list-item>
          <text:list-item><text:p>Three</text:p></text:list-item>
          <text:list-item>${nested}</text:list-item>
          <text:list-item><text:p>Four</text:p></text:list-item>
        </text:list>
        <text:list text:style-name="Numbered" text:continue-numbering="true" xml:id="second">
          <text:list-item text:start-value="19">${nested}</text:list-item>
          <text:list-item><text:p>Five</text:p></text:list-item>
        </text:list>
        <text:list text:style-name="Numbered" text:continue-list="second">
          <text:list-item><text:p>Six</text:p></text:list-item>
          <text:list-item text:start-value="7"><text:p>Seven</text:p>${nested}</text:list-item>
        </text:list>
      </office:text></office:body></office:document-content>`.replaceAll(/>\s+</g, "><"),
    );
    const result = await openDocument(archive, "odt");
    const sublist = '<ol type="a"><li><p>Subitem</p></li></ol>';
    expect(result.pages[0]!.html).toBe(
      `<ol start="3">${sublist}<li><p>Three</p></li>${sublist}<li><p>Four</p></li></ol>` +
        `<ol start="5">${sublist}<li><p>Five</p></li></ol>` +
        `<ol start="6"><li><p>Six</p></li><li value="7"><p>Seven</p>${sublist}</li></ol>`,
    );
  });

  it("hides markers on an ODT list level whose number format is empty, but not on its sub-levels", async () => {
    const ns =
      'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"';
    const archive = new JSZip().file(
      "content.xml",
      `<office:document-content ${ns}><office:automatic-styles>
        <text:list-style style:name="Steps">
          <text:list-level-style-number text:level="1" style:num-format=""/>
          <text:list-level-style-number text:level="2" style:num-format="a"/>
        </text:list-style>
      </office:automatic-styles><office:body><office:text>
        <text:list text:style-name="Steps"><text:list-item><text:p>Note</text:p>
          <text:list><text:list-item><text:p>Letter</text:p></text:list-item></text:list>
        </text:list-item></text:list>
      </office:text></office:body></office:document-content>`.replaceAll(/>\s+</g, "><"),
    );
    const result = await openDocument(archive, "odt");
    expect(result.pages[0]!.html).toBe(
      '<ul data-odf-unmarked><li><p>Note</p><ol type="a"><li><p>Letter</p></li></ol></li></ul>',
    );
  });

  it("keeps ODT footnote citations inline on styled paragraphs", async () => {
    const archive = new JSZip().file(
      "content.xml",
      '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="P1" style:family="paragraph"><style:text-properties fo:font-weight="normal" fo:font-style="normal"/></style:style></office:automatic-styles><office:body><office:text><text:p>Body<text:note text:id="ftn1" text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body><text:p text:style-name="P1">Note</text:p></text:note-body></text:note></text:p></office:text></office:body></office:document-content>',
    );
    const result = await openDocument(archive, "odt");
    expect(result.pages[0]!.html).toBe(
      "<p>Body<sup>1</sup></p><hr><p data-odf-normal-weight data-odf-normal-style><sup>1</sup>Note</p>",
    );
  });

  it("reads odt text and rejects unsupported XML", async () => {
    const archive = new JSZip().file(
      "content.xml",
      `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0"><office:body><office:text><text:p>Field<text:s text:c="0"/> notes<text:note text:id="ftn1" text:note-class="footnote"><text:note-citation>1</text:note-citation><text:note-body>\n  <text:p>Sourced on site</text:p></text:note-body></text:note> today<text:note text:id="edn1" text:note-class="endnote"><text:note-citation>i</text:note-citation><text:note-body><text:h>Appendix</text:h></text:note-body></text:note></text:p>${indexes.join("")}</office:text></office:body></office:document-content>`,
    );
    const result = await openDocument(archive, "odt");
    expect(result.type).toBe("document");
    expect(result.pages[0]!.html).toContain("Field notes");
    expect(result.pages[0]!.html).toBe(
      `<p>Field notes<sup>1</sup> today<sup>i</sup></p>${"<p>Index</p><p>Field notes: 1</p>".repeat(indexes.length)}<hr><p><sup>1</sup>Sourced on site</p><p><sup>i</sup></p><h2>Appendix</h2>`,
    );
    for (const source of [
      '<!DOCTYPE x [<!ENTITY external SYSTEM "file:///etc/passwd">]><x>&external;</x>',
      '<html><body><p title="<!--">x</p><!DOCTYPE x [<!ENTITY e "boom">]><b title="-->">&e;</b></body></html>',
      '<html><body><p title="<![CDATA[">x</p><!DOCTYPE x [<!ENTITY e "boom">]><b title="]]>">&e;</b></body></html>',
      '<!DOC<!DOCTYPE a>TYPE x [<!EN<!DOCTYPE a>TITY e "boom">]><x>&e;</x>',
      '<?test <![CDATA[ ?><!DOCTYPE html [<!ENTITY e "boom">]><html><body><pre><![CDATA[x]]></pre></body></html>',
      '<?test <!-- ?><!DOCTYPE html [<!ENTITY e "boom">]><html><body><!-- x --></body></html>',
      "<html><body>" + "<!--".repeat(80_000) + "</body></html>",
      "<html><body>" + "<![CDATA[".repeat(80_000) + "</body></html>",
      '<html><body><p prototype="x">x</p></body></html>',
    ]) {
      archive.file("content.xml", source);
      await expect(openDocument(archive, "odt")).rejects.toMatchObject({ code: "xmlInvalid" });
    }
  });

  it("handles a DOCTYPE followed by a very long run of spaces in linear time", async () => {
    const archive = new JSZip().file("content.xml", `<!DOCTYPE${" ".repeat(200_000)}`);
    const started = performance.now();
    await expect(openDocument(archive, "odt")).rejects.toMatchObject({ code: "xmlInvalid" });
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("decodes character references by XML rules and keeps CDATA literal", async () => {
    const archive = new JSZip().file(
      "content.xml",
      odtContent("<text:p>a&#133;b&#x85; &amp;&lt;i&gt; <![CDATA[&amp;]]></text:p>"),
    );
    const result = await openDocument(archive, "odt");
    expect(result.pages[0]!.html).toBe("<p>a\u0085b\u0085 &amp;&lt;i&gt; &amp;amp;</p>");
  });

  it("refuses a part that names an encoding the engine does not know", async () => {
    const archive = new JSZip().file(
      "content.xml",
      `<?xml version="1.0" encoding="not-a-charset"?>${odtContent("<text:p>x</text:p>")}`,
    );
    await expect(openDocument(archive, "odt")).rejects.toMatchObject({ code: "xmlInvalid" });
  });

  it("drops an image whose extension is the name of an inherited object key", async () => {
    const archive = new JSZip()
      .file("Pictures/a.constructor", PNG_1X1, { base64: true })
      .file(
        "content.xml",
        odtContent(
          '<text:p>kept<draw:frame><draw:image xlink:href="Pictures/a.constructor"/></draw:frame></text:p>',
        ),
      );
    const html = (await openDocument(archive, "odt")).pages[0]!.html;
    expect(html).toBe("<p>kept</p>");
  });

  it("renders a link as its text and drops annotations and embedded objects", async () => {
    const archive = new JSZip().file(
      "content.xml",
      odtContent(
        '<text:p>See <text:a xlink:type="simple" xlink:href="https://example.com/">site</text:a><office:annotation><text:p>secret</text:p></office:annotation></text:p><draw:frame><draw:object xlink:href="./Object 1"/></draw:frame>',
      ),
    );
    const result = await openDocument(archive, "odt");
    expect(result.pages).toHaveLength(1);
    expect(result.pages[0]!.html).toBe("<p>See site</p>");
  });

  it("inlines only bounded raster images from the archive", async () => {
    const archive = new JSZip()
      .file("Pictures/a.png", PNG_1X1, { base64: true })
      .file("Pictures/a.svg", "<svg/>")
      .file(
        "content.xml",
        odtContent(
          '<text:p><draw:frame><svg:title>Chart</svg:title><draw:image xlink:href="Pictures/a.png"/></draw:frame><draw:frame><draw:image xlink:href="https://example.com/x.png"/></draw:frame><draw:frame><draw:image xlink:href="../outside.png"/></draw:frame><draw:frame><draw:image xlink:href="Pictures/a.svg"/></draw:frame></text:p>',
        ),
      );
    const html = (await openDocument(archive, "odt")).pages[0]!.html;
    expect(html.match(/<img/g)).toHaveLength(1);
    expect(html).toContain('src="data:image/png;base64,');
    expect(html).toContain('alt="Chart"');
    expect(html).not.toContain("https:");
    expect(html).not.toContain("a.svg");
    expect(html).not.toContain("outside");
  });

  it("throws a coded failure for each malformed document", async () => {
    const cases: { archive: JSZip; code: string }[] = [
      { archive: new JSZip(), code: "odfNoContent" },
      {
        archive: new JSZip().file(
          "content.xml",
          '<!DOCTYPE x [<!ENTITY a "b">]><office:document-content/>',
        ),
        code: "xmlInvalid",
      },
      {
        archive: new JSZip().file(
          "content.xml",
          `<office:document-content ${ODF_NS}><office:body><office:spreadsheet/></office:body></office:document-content>`,
        ),
        code: "odfPageCount",
      },
      {
        archive: new JSZip().file(
          "content.xml",
          odtContent(
            '<table:table><table:table-row table:number-rows-repeated="abc"><table:table-cell><text:p>x</text:p></table:table-cell></table:table-row></table:table>',
          ),
        ),
        code: "repeatedContentInvalid",
      },
      {
        archive: new JSZip().file(
          "content.xml",
          odtContent(
            `<table:table><table:table-row table:number-rows-repeated="500"><table:table-cell table:number-columns-repeated="50"><text:p>${"a".repeat(700)}</text:p></table:table-cell></table:table-row></table:table>`,
          ),
        ),
        code: "renderedTooLarge",
      },
    ];
    for (const { archive, code } of cases) {
      await expect(openDocument(archive, "odt")).rejects.toMatchObject({ code });
    }
  });
});
