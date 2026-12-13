import { describe, expect, it } from "vitest";
import { escapeHtml, FONT_SPECIMEN_SIZES, fontSpecimenDocument } from "./font-document";

describe("escapeHtml", () => {
  it("escapes ampersands, then angle brackets", () => {
    expect(escapeHtml("a & <b>")).toBe("a &amp; &lt;b&gt;");
  });
});

describe("fontSpecimenDocument", () => {
  const document = fontSpecimenDocument({
    dataUrl: "data:application/octet-stream;base64,AAAA",
    colorScheme: "dark",
    background: "#000",
    foreground: "#fff",
    heading: "<h>",
    sample: "s & t",
  });

  it("allows only inline styles and data fonts", () => {
    expect(document).toContain(
      `content="default-src 'none'; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"`,
    );
    expect(document).not.toContain("<script");
  });

  it("uses the theme colours and the font data", () => {
    expect(document).toContain("color-scheme:dark;background:#000;color:#fff");
    expect(document).toContain("src:url('data:application/octet-stream;base64,AAAA')");
  });

  it("escapes the heading and shows the sample once per size", () => {
    expect(document).toContain("<h1>&lt;h&gt;</h1>");
    for (const size of FONT_SPECIMEN_SIZES) {
      expect(document).toContain(
        `<p style="font-size:${size}px"><small>${size} px</small>s &amp; t</p>`,
      );
    }
    expect(document.split("<small>").length - 1).toBe(FONT_SPECIMEN_SIZES.length);
  });
});
