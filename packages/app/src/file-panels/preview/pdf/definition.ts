import { definePreviewPanel } from "../define-preview-panel";

/** The daemon reports a PDF as binary, or as text when its bytes are all ASCII, so no fileKind. */
export const pdfPreviewPanel = definePreviewPanel({
  name: "pdf",
  extensions: ["pdf"],
  icon: "FileText",
});
