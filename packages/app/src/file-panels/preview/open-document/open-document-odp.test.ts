// Ported from t3code (MIT), apps/web/src/components/files/FilePreviewPanel.test.ts @ 5769aab5. See ../LICENSE.t3code
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { openDocument } from "./open-document";

const ODP_NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" xmlns:drawooo="http://openoffice.org/2010/draw" xmlns:xlink="http://www.w3.org/1999/xlink"';
const odpContent = (pages: string) =>
  `<office:document-content ${ODP_NS}><office:body><office:presentation>${pages}</office:presentation></office:body></office:document-content>`;
const textFrame = (body: string, attributes = "") =>
  `<draw:frame${attributes}><draw:text-box>${body}</draw:text-box></draw:frame>`;
const slides = (content: string) => openDocument(new JSZip().file("content.xml", content), "odp");
const NUMBERED_DECK = odpContent(
  `<draw:page draw:name="Intro">${textFrame("<text:p>Slide <text:page-number>&lt;number&gt;</text:page-number></text:p>")}</draw:page>` +
    `<draw:page draw:name=" ">${textFrame("<text:p><text:page-number>&lt;number&gt;</text:page-number> of 2</text:p>")}</draw:page>`,
);
const TEXT_FIELD = `<office:document-content ${ODP_NS}><office:body><office:text><text:p><text:page-number>&lt;number&gt;</text:page-number></text:p></office:text></office:body></office:document-content>`;
const DRAWING = `<office:document-content ${ODP_NS}><office:body><office:drawing><draw:page draw:name="page1">${textFrame("<text:p>Sketch</text:p>")}</draw:page></office:drawing></office:body></office:document-content>`;

describe("openDocument for presentations", () => {
  it("leaves out ODP objects on a layer hidden on screen", async () => {
    const ns =
      'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"';
    const frame = (layer: string, words: string) =>
      `<draw:frame draw:layer="${layer}"><draw:text-box><text:p>${words}</text:p></draw:text-box></draw:frame>`;
    const archive = new JSZip()
      .file(
        "styles.xml",
        `<office:document-styles ${ns}><office:styles/><office:master-styles><draw:layer-set><draw:layer draw:name="layout"/><draw:layer draw:name="Draft" draw:display="none"/><draw:layer draw:name="HandoutLayer" draw:display="printer"/></draw:layer-set></office:master-styles></office:document-styles>`,
      )
      .file(
        "content.xml",
        `<office:document-content ${ns}><office:body><office:presentation><draw:page draw:name="page1">${frame("layout", "Visible slide text")}${frame("Draft", "Draft note")}${frame("HandoutLayer", "Printed handout only")}</draw:page></office:presentation></office:body></office:document-content>`,
      );
    const result = await openDocument(archive, "odp");
    expect(result.pages.map((page) => page.html)).toEqual(["<p>Visible slide text</p>"]);
  });

  it("keeps text formatting from the drawing style of an ODP shape", async () => {
    // Impress's Filled and Outlined drawing styles inherit bold text from its Shapes style.
    const ns =
      'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
    const archive = new JSZip()
      .file(
        "styles.xml",
        `<office:document-styles ${ns}><office:styles><style:style style:name="Graphic" style:family="graphic"/><style:style style:name="Shapes" style:family="graphic" style:parent-style-name="Graphic"><style:text-properties fo:font-size="18pt" fo:font-weight="bold"/></style:style><style:style style:name="Filled" style:family="graphic" style:parent-style-name="Shapes"><style:graphic-properties draw:fill="gradient"/></style:style><style:style style:name="Filled_20_Blue" style:display-name="Filled Blue" style:family="graphic" style:parent-style-name="Filled"><style:text-properties fo:color="#ffffff"/></style:style></office:styles></office:document-styles>`,
      )
      .file(
        "content.xml",
        `<office:document-content ${ns}><office:automatic-styles><style:style style:name="gr1" style:family="graphic" style:parent-style-name="Filled_20_Blue"><style:graphic-properties fo:min-height="0cm" fo:min-width="0cm"/><style:paragraph-properties style:writing-mode="lr-tb"/></style:style><style:style style:name="gr2" style:family="graphic"><style:text-properties style:text-underline-style="solid" style:text-line-through-style="solid" style:text-position="sub 58%"/></style:style><style:style style:name="P1" style:family="paragraph"><style:text-properties style:text-underline-style="none" style:text-line-through-style="none" style:text-position="0%"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page draw:name="page1"><draw:custom-shape draw:style-name="gr1" draw:layer="layout"><text:p>Filled blue label</text:p><draw:enhanced-geometry draw:type="rectangle"/></draw:custom-shape><draw:custom-shape draw:style-name="gr2"><text:p>Old price</text:p><text:p text:style-name="P1">New price</text:p></draw:custom-shape></draw:page></office:presentation></office:body></office:document-content>`,
      );
    const result = await openDocument(archive, "odp");
    expect(result.pages[0]!.html).toBe(
      "<strong><p>Filled blue label</p></strong><p><sub><u><s>Old price</s></u></sub></p><p>New price</p>",
    );
  });

  it("keeps bold from the presentation style of an ODP title", async () => {
    // Impress's Sunset template makes titles bold in its title style, after the style's bullet list.
    const ns =
      'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0"';
    const archive = new JSZip()
      .file(
        "styles.xml",
        `<office:document-styles ${ns}><office:styles><style:style style:name="Sunset-title" style:family="presentation"><style:graphic-properties draw:fill="none"><text:list-style style:name="Sunset-title"><text:list-level-style-bullet text:level="1" text:bullet-char="●"><style:text-properties fo:font-size="45%"/></text:list-level-style-bullet></text:list-style></style:graphic-properties><style:text-properties fo:font-size="33pt" fo:font-style="normal" fo:font-weight="bold"/></style:style></office:styles></office:document-styles>`,
      )
      .file(
        "content.xml",
        `<office:document-content ${ns}><office:automatic-styles><style:style style:name="pr1" style:family="presentation" style:parent-style-name="Sunset-title"><style:graphic-properties fo:min-height="2.5cm"/></style:style></office:automatic-styles><office:body><office:presentation><draw:page draw:name="page1"><draw:frame presentation:style-name="pr1" draw:layer="layout" presentation:class="title"><draw:text-box><text:p>Quarterly results</text:p></draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>`,
      );
    const result = await openDocument(archive, "odp");
    expect(result.pages[0]!.html).toBe("<strong><p>Quarterly results</p></strong>");
  });

  it("keeps an ODP slide's indented bullets at their own levels", async () => {
    const ns =
      'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"';
    const archive = new JSZip().file(
      "content.xml",
      `<office:document-content ${ns}><office:body><office:presentation><draw:page draw:name="Slide"><draw:frame><draw:text-box>
        <text:list>
          <text:list-item><text:soft-page-break/><text:list>
            <text:list-item><text:p>Indented first</text:p></text:list-item>
            <text:list-item><text:list><text:list-item><text:p>Deep</text:p></text:list-item></text:list></text:list-item>
          </text:list></text:list-item>
          <text:list-item><text:p>Top</text:p></text:list-item>
        </text:list>
      </draw:text-box></draw:frame></draw:page></office:presentation></office:body></office:document-content>`.replaceAll(
        />\s+</g,
        "><",
      ),
    );
    const result = await openDocument(archive, "odp");
    expect(result.pages.map((page) => page.html)).toEqual([
      "<ul><ul><li><p>Indented first</p></li><ul><li><p>Deep</p></li></ul></ul><li><p>Top</p></li></ul>",
    ]);
  });

  it("numbers slides, names them, and pages by slide", async () => {
    expect(await slides(NUMBERED_DECK)).toEqual({
      type: "document",
      navigation: "slide",
      pages: [
        { title: "Intro", html: "<p>Slide 1</p>" },
        { title: undefined, html: "<p>2 of 2</p>" },
      ],
    });
    const text = await openDocument(new JSZip().file("content.xml", TEXT_FIELD), "odt");
    expect(text.navigation).toBe("page");
    expect(text.pages[0]!.html).toBe("<p>&lt;number&gt;</p>");
  });

  it("does not show speaker notes", async () => {
    const result = await slides(
      `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0"><office:body><office:presentation><draw:page draw:name="Overview"><text:h>Launch plan</text:h><presentation:notes><draw:frame><draw:text-box><text:p>Speaker only</text:p></draw:text-box></draw:frame></presentation:notes></draw:page></office:presentation></office:body></office:document-content>`,
    );
    expect(result.pages).toEqual([{ title: "Overview", html: "<h2>Launch plan</h2>" }]);
  });

  it("drops shapes hidden on screen, embedded objects and link targets", async () => {
    const result = await slides(
      odpContent(
        `<draw:page draw:name="Links">${textFrame("<text:p>Hidden shape</text:p>", ' drawooo:display="none"')}<draw:frame><draw:object xlink:href="./Object 1"/></draw:frame>${textFrame('<text:p>See <text:a xlink:href="https://example.com/l">site</text:a></text:p>')}</draw:page>`,
      ),
    );
    expect(result.pages.map((page) => page.html)).toEqual(["<p>See site</p>"]);
    const json = JSON.stringify(result);
    for (const dropped of ["Hidden shape", "Object 1", "example.com"])
      expect(json).not.toContain(dropped);
  });

  it("a damaged styles.xml loses its layers, not the slides", async () => {
    const frame = (layer: string, words: string) =>
      `<draw:frame draw:layer="${layer}"><draw:text-box><text:p>${words}</text:p></draw:text-box></draw:frame>`;
    const archive = new JSZip()
      .file("styles.xml", '<!DOCTYPE x [<!ENTITY a "b">]><office:document-styles/>')
      .file(
        "content.xml",
        odpContent(
          `<draw:page draw:name="page1">${frame("layout", "Visible slide text")}${frame("Draft", "Draft note")}${frame("HandoutLayer", "Printed handout only")}</draw:page>`,
        ),
      );
    const result = await openDocument(archive, "odp");
    expect(result.pages.map((page) => page.html)).toEqual([
      "<p>Visible slide text</p><p>Draft note</p><p>Printed handout only</p>",
    ]);
  });

  it("throws a coded failure for a deck with no slides or too many slides", async () => {
    for (const content of [
      odpContent(""),
      odpContent("<draw:page/>".repeat(501)),
      TEXT_FIELD,
      DRAWING,
    ])
      await expect(slides(content)).rejects.toMatchObject({ code: "odfPageCount" });
  });
});
