import { definePreviewPanel } from "../define-preview-panel";

/** Every daemon reports a UTF-8 .rtf as text, so the panel keeps Source beside the document. */
export const rtfPreviewPanel = definePreviewPanel({
  name: "rtf",
  extensions: ["rtf"],
  fileKind: "text",
  icon: "FileType",
});
