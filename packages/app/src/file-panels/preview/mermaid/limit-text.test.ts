// Ported from t3code (MIT), apps/server/src/workspace/WorkspaceFileSystem.test.ts @ 5769aab5. See ../LICENSE.t3code
import { describe, expect, it } from "vitest";
import { limitMermaidPreviewText, MERMAID_PREVIEW_MAX_BYTES } from "./limit-text";

describe("limitMermaidPreviewText", () => {
  it("drops a multibyte character split by the read limit", () => {
    const text = `${"a".repeat(MERMAID_PREVIEW_MAX_BYTES - 1)}€`;

    expect(limitMermaidPreviewText(text)).toEqual({
      text: "a".repeat(MERMAID_PREVIEW_MAX_BYTES - 1),
      truncated: true,
      byteLength: MERMAID_PREVIEW_MAX_BYTES + 2,
    });
  });

  it("keeps a text of exactly 1 MiB whole", () => {
    const text = "a".repeat(MERMAID_PREVIEW_MAX_BYTES);

    expect(limitMermaidPreviewText(text)).toEqual({ text, truncated: false });
  });

  it("keeps a short text whole", () => {
    const text = "flowchart LR\n  A --> B";

    expect(limitMermaidPreviewText(text)).toEqual({ text, truncated: false });
  });

  it("keeps a multibyte text that is long in characters but within 1 MiB", () => {
    const text = "€".repeat(MERMAID_PREVIEW_MAX_BYTES / 3 - 1);

    expect(limitMermaidPreviewText(text)).toEqual({ text, truncated: false });
  });
});
