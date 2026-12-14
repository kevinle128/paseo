import { definePreviewPanel } from "../define-preview-panel";

/** An EPUB is a zip; every daemon reports a non-empty one as binary. */
export const epubPreviewPanel = definePreviewPanel({
  name: "epub",
  extensions: ["epub"],
  fileKind: "binary",
  icon: "BookOpen",
});
