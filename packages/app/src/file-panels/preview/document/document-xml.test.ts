import { describe, expect, it } from "vitest";
import { parseXml, text } from "./document-xml";

describe("parseXml entity rules", () => {
  it("keeps HTML named entities literal by default", () => {
    const root = parseXml("<p>&copy; &#133;</p>");
    expect(text(root)).toBe("&copy; \u0085");
  });

  it("decodes HTML named entities in text and attributes when asked", () => {
    const root = parseXml(
      '<p title="&copy; &mdash; &NotEqualTilde;">&copy; &mdash; &NotEqualTilde;</p>',
      {
        entities: "html",
      },
    );
    const decoded = "© — ≂̸";
    expect(text(root)).toBe(decoded);
    expect(root.children[0]?.attrs.title).toBe(decoded);
  });
});
