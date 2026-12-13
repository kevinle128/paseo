import { definePreviewPanel } from "../define-preview-panel";

/** An OpenDocument file is a zip; every daemon reports a non-empty one as binary. */
export const odsPreviewPanel = definePreviewPanel({
  name: "ods",
  extensions: ["ods"],
  fileKind: "binary",
  icon: "FileSpreadsheet",
});
