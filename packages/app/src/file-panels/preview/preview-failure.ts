// A preview failure crosses a worker boundary as plain data: a code the window translates, or the
// message of a library error. Workers have no i18n catalogs, so they throw a PreviewError and the
// window picks the text. Ported from t3code (MIT, see LICENSE.t3code), without its schema library.

/**
 * Every code has a string at `panels.file.preview.failure.<code>`. A format adds its own codes
 * here together with their strings.
 */
export const PREVIEW_FAILURE_CODES = [
  "fileLoadFailed",
  "documentTooLarge",
  "previewFailed",
  "readFailed",
  "passwordRequired",
  "passwordIncorrect",
  "timeout",
  "engineStopped",
  "engineUnreadable",
  "audioUnsupported",
  "audioLoadFailed",
  "videoUnplayable",
  "rtfInvalid",
  "rtfTooManyPages",
  "rtfTooMuchContent",
  "rtfTooDeep",
  "rtfDamaged",
  "rtfByteEscape",
  "rtfBinaryData",
  "rtfCodePage",
  "textBinary",
  "textLineTooLong",
  "textTooManyRows",
  "fontDamaged",
  "diagramRenderFailed",
  "diagramTooLong",
  "tableUnavailable",
  "databaseTooManyTables",
  "archiveTooManyEntries",
  "archivePathTooLong",
  "archiveExpandedTooLarge",
  "encryptionUnsupported",
  "zipUnreadable",
  "zip64Unsupported",
  "zip64Damaged",
  "zipDirectoryDamaged",
  "officeInvalid",
  "officeNotOpenXml",
  "officeTooLargeExpanded",
  "officeTooManyEntries",
  "officeXmlDeclarations",
  "wordXmlNesting",
  "wordSectionMarkup",
  "wordNoBody",
  "wordLimitedSectionMarkup",
  "wordLimitedAliasedPart",
  "wordLimitedRelationship",
  "wordLimitedXmlNesting",
  "wordLimitedArchivePaths",
  "wordLimitedAuxiliaryMarkup",
  "wordLimitedExpandedMarkup",
  "wordFontsUnprepared",
  "wordNoPages",
  "workbookCellCoordinates",
  "workbookDimensions",
  "workbookXmlNesting",
  "workbookStructure",
  "workbookRowCoordinates",
  "workbookTooManyRows",
  "workbookInconsistentRows",
  "workbookTooManyCells",
  "workbookCellMetadata",
  "workbookNoData",
  "workbookDuplicateStyles",
  "workbookSheetCount",
  "workbookMissingSheet",
  "xmlInvalid",
  "xmlTooDeep",
  "xmlTooMuchContent",
  "renderedTooLarge",
  "repeatedContentInvalid",
  "odfNoContent",
  "odfPageCount",
  "officeDecryptionLimit",
  "odsSheetCount",
  "odsCellTooLarge",
  "odsTooMuchText",
  "sheetUnavailable",
  "imageLoadFailed",
  "imageDecodingUnavailable",
  "imageTooLarge",
  "imageMetadataTooLarge",
  "heifMetadataInvalid",
  "heifDimensionsInvalid",
  "heifNoDimensions",
  "tiffMetadataInvalid",
  "tiffMetadataTruncated",
  "tiffMetadataType",
  "tiffMetadataPointer",
  "tiffStripInvalidOrOversized",
  "tiffLzwInvalid",
  "tiffStripTruncated",
  "tiffStripLayout",
  "tiffStripInvalid",
  "tiffStripOversized",
  "tiffCompression",
  "tiffDataTooLarge",
  "tiffNoImage",
  "tiffOrientation",
  "tiffColorFormat",
  "notebookCellTooLarge",
  "notebookUnsupported",
  "notebookTooManyOutputs",
  "textNotUtf8",
  "textFileChanged",
  "textCopyBeforeLoaded",
  "presentationNoWorkerFonts",
  "tarNumericFormat",
  "tarHeaderDamaged",
  "archiveEntryDamaged",
  "archiveMetadataTooLarge",
  "tarMetadataDamaged",
  "archiveEmpty",
  "archiveEntryUnavailable",
  "archiveEntryTooLarge",
  "archiveEntryNotPreviewable",
  "archiveNativeUnsupported",
  "archiveSaveUnavailable",
  "diskImageDamaged",
  "diskImageUnsupported",
  "diskImageApfs",
  "diskImageEncrypted",
  "diskImageTooLarge",
  "diskImageTooManyEntries",
  "diskImageCompressionUnsupported",
  "diskImageEntryCompressed",
  "diskImageTooMuchWork",
  "epubNoPackage",
  "epubChapterCount",
  "epubNoChapters",
  "epubDrm",
] as const;

export type PreviewFailureCode = (typeof PREVIEW_FAILURE_CODES)[number];

export interface PreviewFailure {
  readonly message: string;
  readonly code?: PreviewFailureCode;
  readonly sizeBytes?: number | undefined;
}

/** Thrown where catalogs are not loaded (workers); the window shows `previewFailureKey`. */
export class PreviewError extends Error {
  readonly code: PreviewFailureCode;
  readonly sizeBytes: number | undefined;

  constructor(code: PreviewFailureCode, options?: { sizeBytes?: number }) {
    super(code);
    this.name = "PreviewError";
    this.code = code;
    this.sizeBytes = options?.sizeBytes;
  }
}

export function isPreviewError(cause: unknown): cause is PreviewError {
  return cause instanceof PreviewError;
}

export function isPreviewFailureCode(value: unknown): value is PreviewFailureCode {
  return PREVIEW_FAILURE_CODES.some((code) => code === value);
}

/**
 * A file read past its `maxBytes` is a `documentTooLarge` failure with the size. Matched by name,
 * with no import: workers load this file through `worker-rpc`, and the plugin client package pulls
 * in React hooks that a worker bundle must not carry. The name is set in the error's constructor,
 * so minification keeps it.
 */
function toPreviewError(cause: unknown): unknown {
  if (cause instanceof Error && cause.name === "PluginFileTooLargeError") {
    const sizeBytes: unknown = Reflect.get(cause, "sizeBytes");
    return new PreviewError("documentTooLarge", {
      sizeBytes: typeof sizeBytes === "number" ? sizeBytes : undefined,
    });
  }
  return cause;
}

/** The error to show a "Load anyway" action for, or null when the failure is another kind. */
export function previewDownloadFailure(cause: unknown): PreviewError | null {
  const error = toPreviewError(cause);
  return isPreviewError(error) && error.code === "documentTooLarge" ? error : null;
}

/** Turns anything a viewer or worker threw into data that can cross a worker boundary. */
export function previewFailure(rawCause: unknown, fallback: PreviewFailureCode): PreviewFailure {
  const cause = toPreviewError(rawCause);
  if (isPreviewError(cause)) {
    return {
      code: cause.code,
      message: cause.code,
      sizeBytes: cause.sizeBytes,
    };
  }
  if (cause instanceof Error) return { message: cause.message };
  return { code: fallback, message: fallback };
}

/** The i18n key of a failure's text. A failure with no code carries its own message instead. */
export function previewFailureKey(code: PreviewFailureCode): string {
  return `panels.file.preview.failure.${code}`;
}
