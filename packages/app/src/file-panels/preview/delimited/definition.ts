import { definePreviewPanel } from "../define-preview-panel";

/** Every daemon reports a UTF-8 .csv or .tsv as text, so the panel keeps Source beside the table. */
export const tablePreviewPanel = definePreviewPanel({
  name: "table",
  extensions: ["csv", "tsv"],
  fileKind: "text",
  icon: "Table",
});
