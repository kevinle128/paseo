import { definePreviewPanel } from "../define-preview-panel";
import { VIDEO_PREVIEW_EXTENSIONS } from "../kind";

/** The daemon reports these formats as binary, whatever their bytes. */
export const videoPreviewPanel = definePreviewPanel({
  name: "video",
  extensions: VIDEO_PREVIEW_EXTENSIONS,
  fileKind: "binary",
  icon: "FileVideo",
});
