// Ported from t3code (MIT), apps/web/src/components/files/largeTextProtocol.ts @ 5769aab5. See ../LICENSE.t3code
import type { PreviewDelimiter } from "../delimited/delimited";
import type { PreviewFailure } from "../preview-failure";

export const LARGE_TEXT_MAX_ROWS = 5_000_000;
export const LARGE_TEXT_MAX_COLUMNS = 1024;
export const PREVIEW_PAGE_ROWS = 32;

export type TextPreviewRequest =
  | {
      type: "open";
      /** The whole text, already in the window (a CSV within the whole-file budget). */
      text?: string;
      /** Bytes follow as `chunk` messages, one per `pull` reply, then `end`. */
      stream?: true;
      /** Bytes of the version being streamed; checked against the cap before any pull. */
      sizeBytes?: number;
      /** The bytes are the start of a larger file, so a character cut at the end is not an error. */
      truncated?: boolean;
      /** The user chose to read a file past the size cap. */
      allowLargeFile?: boolean;
      delimiter: PreviewDelimiter | null;
    }
  | { type: "chunk"; bytes: ArrayBuffer }
  | { type: "end" }
  | { type: "page"; index: number }
  | { type: "copy" };

export type TextPreviewResult =
  | {
      type: "meta";
      count: number;
      columns: number;
      columnsTruncated: boolean;
      complete: boolean;
      sizeBytes?: number;
    }
  | { type: "page"; index: number; rows: string[][] }
  /** The worker wants the next chunk of the stream. */
  | { type: "pull" }
  | { type: "copy"; text: string }
  | ({ type: "error"; operation: TextPreviewRequest["type"] } & PreviewFailure);
