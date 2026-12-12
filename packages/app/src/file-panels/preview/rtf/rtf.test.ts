// Ported from t3code (MIT), apps/web/src/components/files/FilePreviewPanel.test.ts @ 5769aab5. See ../LICENSE.t3code
import { describe, expect, it } from "vitest";
import { openRtf } from "./rtf";

const bytes = (text: string) => new TextEncoder().encode(text).buffer;

describe("openRtf", () => {
  it("decodes rich text formatting and Unicode without showing hidden destinations", () => {
    const result = openRtf(
      bytes(
        String.raw`{\rtf1\ansi{\fonttbl{\f0 Hidden font;}}Hello \b bold\b0\par Unicode: \u945?{\*\unknown hidden\_\emspace\zwj}{\field{\*\fldinst HYPERLINK "https://example.com"}{\fldrslt visible}}}`,
      ),
    );
    expect(result.type).toBe("document");
    const html = result.pages[0]!.html;
    expect(html.replaceAll(/<[^>]*>/g, "")).toBe("Hello boldUnicode: αvisible");
    expect(html).toContain("<strong>");
    expect(html).not.toContain("https:");
    const styled = openRtf(
      bytes(
        "{\\rtf1\\ansi\\b \\uc0\\u55357 \\u56960  Launch\\b0  \\i\\uc1\\u-10187?\\u-8904?\\i0}",
      ),
    );
    expect(styled.pages[0]!.html).toBe(
      "<p data-rtf-whitespace><strong>🚀 Launch</strong> <em>𝔸</em></p>",
    );
    const fallbacks = openRtf(bytes("{\\rtf1\\b\\uc1\\u-10179\\_\\uc0\\u-8576 }"));
    expect(fallbacks.pages[0]!.html).toBe("<p data-rtf-whitespace><strong>🚀</strong></p>");
    // A plain string, not String.raw: the test transform cooks a raw `鑚` into one character.
    const longFallback = openRtf(bytes("{\\rtf1\\ansi\\uc11\\u945abcdefghijkZ}"));
    expect(longFallback.pages[0]!.html).toBe("<p data-rtf-whitespace>αZ</p>");
    const joined = openRtf(bytes(String.raw`{\rtf1\ansi kit 42-\zwnbo A}`));
    expect(joined.pages[0]!.html).toBe("<p data-rtf-whitespace>kit 42-⁠A</p>");
    const escapedBreak = openRtf(bytes("{\\rtf1\\b A\\u66\\\nC\\par D}"));
    expect(escapedBreak.pages[0]!.html).toBe(
      "<p data-rtf-whitespace><strong>ABC</strong><br><strong>D</strong></p>",
    );
    const underlines = openRtf(
      bytes(
        String.raw`{\rtf1\ansi{\ul single} {\uldb double\uldb0  plain} {\ulw words} {\uld dotted} {\ulwave wave} {\ulc1 color}}`,
      ),
    );
    expect(underlines.pages[0]!.html).toBe(
      "<p data-rtf-whitespace><u>single</u> <u>double</u> plain <u>words</u> <u>dotted</u> <u>wave</u> color</p>",
    );
    const scripts = openRtf(
      bytes(
        String.raw`{\rtf1\ansi{\strike old} \strike on\strike0  off \striked1 dbl\striked0  plain x\super 2\nosupersub+H\sub 2\super+\nosupersub O {\sub scoped} \strike\super both\plain  reset}`,
      ),
    );
    expect(scripts.pages[0]!.html).toBe(
      "<p data-rtf-whitespace><s>old</s> <s>on</s> off <s>dbl</s> plain x<sup>2</sup>+H<sub>2</sub><sup>+</sup>O <sub>scoped</sub> <sup><s>both</s></sup> reset</p>",
    );
  });

  it("decodes Mac Cyrillic RTF text with the Microsoft CP10007 mapping", () => {
    const macCyrillic = String.raw`\'8f\'f0\'e8 \'a2\'b6\'ff`;
    for (const source of [
      String.raw`{\rtf1\ansi\ansicpg10007 ${macCyrillic}}`,
      String.raw`{\rtf1\ansi{\fonttbl{\f0\fcharset89 Mac;}}\f0 ${macCyrillic}}`,
      String.raw`{\rtf1\ansi{\fonttbl{\f0\cpg10007 Mac;}}\f0 ${macCyrillic}}`,
    ]) {
      const result = openRtf(bytes(source));
      expect(result.pages[0]!.html).toBe("<p data-rtf-whitespace>При ¢∂¤</p>");
    }
  });

  it("keeps a UTF-8 U+FEFF that starts a formatted run", () => {
    for (const source of [
      String.raw`{\rtf1\ansi\ansicpg65001 A{\b \'ef\'bb\'bfB}}`,
      String.raw`{\rtf1\ansi{\fonttbl{\f0\cpg65001 U;}}\f0 A{\b \'ef\'bb\'bfB}}`,
      String.raw`{\rtf1\ansi\ansicpg65001{\fonttbl{\f0\fcharset1 U;}}\f0 A{\b \'ef\'bb\'bfB}}`,
    ]) {
      const result = openRtf(bytes(source));
      expect(result.pages[0]!.html).toBe("<p data-rtf-whitespace>A<strong>\u{FEFF}B</strong></p>");
    }
  });

  it("lets \\fcharset1 fonts follow the document code page", () => {
    for (const [source, text] of [
      [String.raw`{\rtf1\ansi{\fonttbl{\f0\fcharset1 A;}}\ansicpg1251\f0 \'cf\'f0\'e8}`, "При"],
      [String.raw`{\rtf1\ansi{\fonttbl{\f0\fcharset204\fcharset1 A;}}\ansicpg1250\f0 \'e8}`, "č"],
      [String.raw`{\rtf1\ansi\ansicpg1251{\fonttbl{\f0\fcharset0 A;}}\f0 \'cf\'f0\'e8}`, "Ïðè"],
    ] as const) {
      const result = openRtf(bytes(source));
      expect(result.pages[0]!.html).toBe(`<p data-rtf-whitespace>${text}</p>`);
    }
  });

  it("throws a coded failure for each malformed input", () => {
    const failures: [string, string][] = [
      ["hello", "rtfInvalid"],
      ["{\\rtf1 a", "rtfDamaged"],
      ["{\\rtf1}}", "rtfDamaged"],
      ["{\\rtf1" + "{".repeat(102), "rtfTooDeep"],
      ["{\\rtf1 \\'zz}", "rtfByteEscape"],
      ["{\\rtf1 \\bin99 x}", "rtfBinaryData"],
      ["{\\rtf1\\ansicpg99999 a}", "rtfCodePage"],
      ["{\\rtf1 " + "a\\page ".repeat(501) + "}", "rtfTooManyPages"],
    ];
    for (const [input, code] of failures) {
      expect(() => openRtf(bytes(input))).toThrow(expect.objectContaining({ code }));
    }
    expect(openRtf(bytes("{\\rtf1 " + "a\\page ".repeat(500) + "}")).pages).toHaveLength(500);
  });

  it("skips a \\bin block of raw bytes, even one that holds braces and a backslash", () => {
    const head = new TextEncoder().encode("{\\rtf1\\ansi a\\bin6 ");
    const data = Uint8Array.from([0xff, 0x00, 0x7d, 0x7b, 0x5c, 0x80]);
    const tail = new TextEncoder().encode(" b}");
    const input = new Uint8Array(head.length + data.length + tail.length);
    input.set(head, 0);
    input.set(data, head.length);
    input.set(tail, head.length + data.length);
    const result = openRtf(input.buffer);
    expect(result.pages[0]!.html.replaceAll(/<[^>]*>/g, "")).toBe("a b");
  });

  it("refuses output past the 8 MiB cap", () => {
    const input = `{\\rtf1\\ansi ${"a".repeat(8 * 1024 * 1024 + 1)}}`;
    expect(() => openRtf(bytes(input))).toThrow(
      expect.objectContaining({ code: "rtfTooMuchContent" }),
    );
  });

  it("drops pictures, objects and field instructions", () => {
    const result = openRtf(
      bytes(
        String.raw`{\rtf1\ansi{\field{\*\fldinst HYPERLINK "https://example.com"}{\fldrslt visible}}{\pict\pngblip 89504e47}{\object\objemb data}}`,
      ),
    );
    expect(result.pages).toHaveLength(1);
    expect(result.pages[0]!.html).toBe("<p data-rtf-whitespace>visible</p>");
  });
});
