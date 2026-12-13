import { definePreviewPanel } from "../define-preview-panel";

/**
 * Every daemon reports these as binary: by extension, or before the preview MIME table by the NUL
 * bytes or invalid UTF-8 in their first bytes. An empty file stays on Source.
 */
export const archivePreviewPanel = definePreviewPanel({
  name: "archive",
  extensions: ["zip", "jar", "tar", "gz", "tgz"],
  fileKind: "binary",
  icon: "FileArchive",
});
