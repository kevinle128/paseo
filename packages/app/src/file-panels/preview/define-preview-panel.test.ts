import { describe, expect, it } from "vitest";
import { definePreviewPanel } from "./define-preview-panel";

describe("definePreviewPanel", () => {
  it("derives the catalog id and presentation title from the name", () => {
    const panel = definePreviewPanel({
      name: "docx",
      extensions: ["docx"],
      fileKind: "binary",
      icon: "FileText",
    });
    expect(panel.catalog).toEqual({
      id: "builtin:docx",
      builtin: true,
      files: { extensions: ["docx"] },
      fileKind: "binary",
    });
    expect(panel.presentation).toEqual({ title: "docx", icon: "FileText" });
  });

  it("leaves fileKind out when the daemon's kind varies", () => {
    const panel = definePreviewPanel({
      name: "pdf",
      extensions: ["pdf"],
      icon: "FileText",
    });
    expect("fileKind" in panel.catalog).toBe(false);
  });
});
