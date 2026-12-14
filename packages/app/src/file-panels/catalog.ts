import { archivePreviewPanel } from "./preview/archive/definition";
import { audioPreviewPanel } from "./preview/audio/definition";
import { tablePreviewPanel } from "./preview/delimited/definition";
import { fontPreviewPanel } from "./preview/font/definition";
import { mermaidPreviewPanel } from "./preview/mermaid/definition";
import { docxPreviewPanel } from "./preview/docx/definition";
import { odpPreviewPanel } from "./preview/odp/definition";
import { epubPreviewPanel } from "./preview/epub/definition";
import { odsPreviewPanel } from "./preview/ods/definition";
import { odtPreviewPanel } from "./preview/odt/definition";
import { pdfPreviewPanel } from "./preview/pdf/definition";
import { imagePreviewPanel } from "./preview/image/definition";
import { notebookPreviewPanel } from "./preview/notebook/definition";
import { pptxPreviewPanel } from "./preview/pptx/definition";
import { rtfPreviewPanel } from "./preview/rtf/definition";
import { sqlitePreviewPanel } from "./preview/sqlite/definition";
import { videoPreviewPanel } from "./preview/video/definition";
import { xlsxPreviewPanel } from "./preview/xlsx/definition";
import type { FilePanelCandidate } from "./resolve";

const renderingPanels = [
  {
    id: "builtin:markdown",
    builtin: true,
    files: { extensions: ["md", "markdown"] },
    fileKind: "text",
  },
  {
    id: "builtin:html",
    builtin: true,
    files: { extensions: ["html", "htm"] },
    fileKind: "text",
  },
  {
    id: "builtin:image",
    builtin: true,
    files: { extensions: ["png", "jpg", "jpeg", "gif", "webp", "svg"] },
    fileKind: "image",
  },
  imagePreviewPanel.catalog,
  pdfPreviewPanel.catalog,
  docxPreviewPanel.catalog,
  odtPreviewPanel.catalog,
  pptxPreviewPanel.catalog,
  odsPreviewPanel.catalog,
  odpPreviewPanel.catalog,
  xlsxPreviewPanel.catalog,
  epubPreviewPanel.catalog,
  audioPreviewPanel.catalog,
  videoPreviewPanel.catalog,
  rtfPreviewPanel.catalog,
  notebookPreviewPanel.catalog,
  tablePreviewPanel.catalog,
  fontPreviewPanel.catalog,
  mermaidPreviewPanel.catalog,
  sqlitePreviewPanel.catalog,
  archivePreviewPanel.catalog,
] as const satisfies readonly FilePanelCandidate[];

/**
 * Paseo's editor, the floor for text files: every text file no other built-in claims has it, so a
 * text file always opens with some panel. A built-in that claims a file owns its source view.
 */
export const sourceFilePanel = {
  id: "builtin:source",
  builtin: true,
  files: "all",
  fileKind: "text",
} as const satisfies FilePanelCandidate;

export type RenderingFilePanel = (typeof renderingPanels)[number];
export type SourceFilePanel = typeof sourceFilePanel;

/**
 * Every panel a host offers, in resolver order: the built-ins that render a file, then plugin
 * panels, then Source. Source is last so a plugin panel is the default over it.
 */
export function filePanelCatalog<Plugin extends FilePanelCandidate>(
  pluginPanels: readonly Plugin[],
): readonly (RenderingFilePanel | Plugin | SourceFilePanel)[] {
  return [...renderingPanels, ...pluginPanels, sourceFilePanel];
}
