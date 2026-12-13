// The largest file each preview reads whole. A file past its cap shows "too large" with a
// "Load anyway" action; the caps come from the preview engines' memory costs, not from the host.
import type { FilePreviewKind } from "./kind";

const MIB = 1024 * 1024;

/** Documents are unpacked in a worker, so a very large one can exhaust its memory. */
export const OFFICE_PREVIEW_MAX_BYTES = 50 * MIB;
/** Notebook and RTF parsers hold the whole text and its tree at once. */
export const TEXT_DOCUMENT_PREVIEW_MAX_BYTES = 8 * MIB;
/** Archives and databases are read from their directory, not unpacked, but are still bounded. */
export const BINARY_PREVIEW_MAX_BYTES = 50 * MIB;
/** pdf.js holds the whole document in its worker. */
export const PDF_PREVIEW_MAX_BYTES = 50 * MIB;
/**
 * The largest HEIC, HEIF or TIFF file the image viewer decodes without "Load anyway", as t3code caps
 * its decode read. Other images have no cap: the browser draws them as it draws any image.
 */
export const IMAGE_DECODE_MAX_BYTES = BINARY_PREVIEW_MAX_BYTES;
/** A font is checked and encoded whole in the window before its specimen shows. */
export const FONT_PREVIEW_MAX_BYTES = 10 * MIB;
/** A text file up to this size is laid out whole; a larger one needs the windowed viewer. */
export const FULL_TEXT_MAX_BYTES = 64 * MIB;
/** The windowed text viewer refuses a file past this size unless the user asks to load it. */
export const LARGE_TEXT_MAX_BYTES = 256 * MIB;

/** The whole-file read cap of a kind, or null when the kind has no cap here. */
export function previewByteLimit(kind: FilePreviewKind): number | null {
  switch (kind) {
    case "docx":
    case "xlsx":
    case "pptx":
    case "odt":
    case "ods":
    case "odp":
    case "epub":
      return OFFICE_PREVIEW_MAX_BYTES;
    case "ipynb":
    case "rtf":
      return TEXT_DOCUMENT_PREVIEW_MAX_BYTES;
    case "archive":
    case "sqlite":
      return BINARY_PREVIEW_MAX_BYTES;
    case "pdf":
      return PDF_PREVIEW_MAX_BYTES;
    case "font":
      return FONT_PREVIEW_MAX_BYTES;
    case "text":
      return LARGE_TEXT_MAX_BYTES;
    default:
      return null;
  }
}

/** Whether a file of `sizeBytes` is past the cap of its kind. An unknown size is never past it. */
export function exceedsPreviewLimit(kind: FilePreviewKind, sizeBytes: number | undefined): boolean {
  const limit = previewByteLimit(kind);
  return limit !== null && sizeBytes !== undefined && sizeBytes > limit;
}
