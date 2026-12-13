import { definePreviewPanel } from "../define-preview-panel";

/** An Excel file is a zip or a CFB container; every daemon reports it as binary. */
export const xlsxPreviewPanel = definePreviewPanel({
  name: "xlsx",
  extensions: ["xlsx"],
  fileKind: "binary",
  icon: "FileSpreadsheet",
});
