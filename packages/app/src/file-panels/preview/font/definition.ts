import { definePreviewPanel } from "../define-preview-panel";

/** The daemon reports these formats as binary before it samples their bytes. */
export const fontPreviewPanel = definePreviewPanel({
  name: "font",
  extensions: ["ttf", "otf", "woff", "woff2"],
  fileKind: "binary",
  icon: "FileType",
});
