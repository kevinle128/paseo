// Ported from t3code (MIT), apps/web/src/components/files/AttachmentFilePreview.browser.test.tsx @ 5769aab5. See ../LICENSE.t3code
import { describe, expect, it } from "vitest";
import { isRefusedMermaidFile } from "./file-guard";

describe("isRefusedMermaidFile", () => {
  it.each([
    'flowchart LR\nA@{ "img": "//attacker.invalid/pixel.png" }',
    'flowchart LR\nA["<img src=//attacker.invalid/pixel.png>"]',
    '%%{init: {"theme": "dark"}}%%\ngraph TD',
    "---\ntitle: x\n---\nflowchart LR",
    'A["a<br>b"]',
    'A["<!-- c -->"]',
    "A@{ shape: rect }",
    "A[img: x]",
    "A[url(x)]",
    "A[@import x]",
    'click A "https://example.com"',
    'A["data:x"]',
    'A["blob:x"]',
    'A["file:x"]',
  ])("refuses %j", (text) => {
    expect(isRefusedMermaidFile(text)).toBe(true);
  });

  it.each([
    "flowchart LR\n  Start --> Ship",
    "sequenceDiagram\n  Alice->>Bob: a < b and x > y",
    "graph TD\n  A[Start] --> B{Choice}",
  ])("allows %j", (text) => {
    expect(isRefusedMermaidFile(text)).toBe(false);
  });

  it("refuses front matter that follows blank or indented lines", () => {
    expect(isRefusedMermaidFile("\n\n  \t---\ntitle: x\n---\nflowchart LR")).toBe(true);
  });

  it("checks a long run of blank lines in linear time", () => {
    const text = `flowchart LR\n${"\n".repeat(49_000)}`;
    const started = performance.now();
    expect(isRefusedMermaidFile(text)).toBe(false);
    expect(performance.now() - started).toBeLessThan(100);
  });
});
