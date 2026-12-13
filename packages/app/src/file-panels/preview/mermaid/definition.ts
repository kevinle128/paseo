import { definePreviewPanel } from "../define-preview-panel";

/** Every daemon reports a UTF-8 .mmd or .mermaid file as text, so the panel keeps Source beside the diagram. */
export const mermaidPreviewPanel = definePreviewPanel({
  name: "mermaid",
  extensions: ["mmd", "mermaid"],
  fileKind: "text",
  icon: "Workflow",
});
