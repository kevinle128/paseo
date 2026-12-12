// Ported from t3code (MIT), packages/client-runtime/src/zip/zipError.ts @ 5769aab5. See ../LICENSE.t3code
import { PreviewError, type PreviewFailureCode } from "../preview-failure";

// Workers load this file, and their errors cross `postMessage` as a code. The window translates
// the code; `message` stays English for logs and tests.
export type ZipErrorCode = Extract<
  PreviewFailureCode,
  | "documentTooLarge"
  | "archiveTooManyEntries"
  | "archivePathTooLong"
  | "archiveExpandedTooLarge"
  | "passwordRequired"
  | "passwordIncorrect"
  | "encryptionUnsupported"
  | "zipUnreadable"
  | "zip64Unsupported"
  | "zip64Damaged"
  | "zipDirectoryDamaged"
>;

const ENGLISH: Record<ZipErrorCode, string> = {
  documentTooLarge: "Preview limited to files under 50 MB.",
  archiveTooManyEntries: "This archive contains more than 2,048 entries.",
  archivePathTooLong: "An archive path is too long to preview.",
  archiveExpandedTooLarge:
    "The expanded archive exceeds the preview size or compression ratio limit.",
  passwordRequired: "This file requires a password.",
  passwordIncorrect: "Incorrect password. Try again.",
  encryptionUnsupported: "This file uses encryption that the preview cannot open.",
  zipUnreadable: "This is not a readable ZIP archive.",
  zip64Unsupported: "Unsupported ZIP64 directory.",
  zip64Damaged: "This ZIP64 directory is too large or damaged.",
  zipDirectoryDamaged: "This ZIP directory is damaged.",
};

/** A ZIP the preview limits reject. */
export class ZipError extends PreviewError {
  declare readonly code: ZipErrorCode;

  constructor(code: ZipErrorCode) {
    super(code);
    this.name = "ZipError";
    this.message = ENGLISH[code];
  }
}
