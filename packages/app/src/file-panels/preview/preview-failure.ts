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

/** The error to show a "Load anyway" action for, or null when the failure is another kind. */
export function previewDownloadFailure(cause: unknown): PreviewError | null {
  return isPreviewError(cause) && cause.code === "documentTooLarge" ? cause : null;
}

/** Turns anything a viewer or worker threw into data that can cross a worker boundary. */
export function previewFailure(cause: unknown, fallback: PreviewFailureCode): PreviewFailure {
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
