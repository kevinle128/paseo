import { definePreviewPanel } from "../define-preview-panel";
import { AUDIO_PREVIEW_EXTENSIONS } from "../kind";

/** The daemon reports these formats as binary before it samples their bytes. */
export const audioPreviewPanel = definePreviewPanel({
  name: "audio",
  extensions: AUDIO_PREVIEW_EXTENSIONS,
  fileKind: "binary",
  icon: "FileAudio",
});
