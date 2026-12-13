import { definePreviewPanel } from "../define-preview-panel";

/** Every daemon reports a UTF-8 .ipynb as text, so the panel keeps Source beside the notebook. */
export const notebookPreviewPanel = definePreviewPanel({
  name: "notebook",
  extensions: ["ipynb"],
  fileKind: "text",
  icon: "NotebookText",
});
