import { definePreviewPanel } from "../define-preview-panel";

/** An OpenDocument file is a zip; every daemon reports a non-empty one as binary. */
export const odpPreviewPanel = definePreviewPanel({
  name: "odp",
  extensions: ["odp"],
  fileKind: "binary",
  icon: "Presentation",
});
