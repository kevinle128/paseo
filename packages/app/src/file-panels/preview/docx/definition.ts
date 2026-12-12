import { definePreviewPanel } from "../define-preview-panel";

/** A Word file is a zip or a CFB container; every daemon reports it as binary. */
export const docxPreviewPanel = definePreviewPanel({
  name: "docx",
  extensions: ["docx"],
  fileKind: "binary",
  icon: "FileText",
});
