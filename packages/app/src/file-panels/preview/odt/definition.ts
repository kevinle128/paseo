import { definePreviewPanel } from "../define-preview-panel";

/** An OpenDocument file is a zip; every daemon reports a non-empty one as binary. */
export const odtPreviewPanel = definePreviewPanel({
  name: "odt",
  extensions: ["odt"],
  fileKind: "binary",
  icon: "FileText",
});
