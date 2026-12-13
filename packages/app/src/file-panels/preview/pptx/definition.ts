import { definePreviewPanel } from "../define-preview-panel";

/** A PowerPoint file is a zip or a CFB container; every daemon reports it as binary. */
export const pptxPreviewPanel = definePreviewPanel({
  name: "pptx",
  extensions: ["pptx"],
  fileKind: "binary",
  icon: "Presentation",
});
