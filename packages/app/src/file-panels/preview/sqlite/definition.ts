import type { FilePanelFile } from "../../resolve";
import { definePreviewPanel } from "../define-preview-panel";
import { binaryPreviewKind } from "../kind";

const panel = definePreviewPanel({
  name: "sqlite",
  extensions: ["sqlite", "sqlite3", "db"],
  fileKind: "binary",
  icon: "Database",
});

/**
 * A .db name belongs to many formats (Berkeley DB, DNS zones). The daemon types a .db as SQLite
 * only when its bytes start with the SQLite header, and kind.ts reads that type.
 */
export const sqlitePreviewPanel = {
  catalog: {
    ...panel.catalog,
    accepts: (file: FilePanelFile) =>
      binaryPreviewKind({ name: file.path, mimeType: file.mimeType }) === "sqlite",
  },
  presentation: panel.presentation,
} as const;
