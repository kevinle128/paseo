// Ported from t3code (MIT), apps/web/src/components/files/largeTextProtocol.ts @ 5769aab5. See ../LICENSE.t3code
import type { PreviewDelimiter } from "../delimited/delimited";
import type { PreviewFailure } from "../preview-failure";

export const LARGE_TEXT_MAX_ROWS = 5_000_000;
export const LARGE_TEXT_MAX_COLUMNS = 1024;
export const PREVIEW_PAGE_ROWS = 32;

export type TextPreviewRequest =
  | { type: "open"; text: string; delimiter: PreviewDelimiter | null }
  | { type: "page"; index: number };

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
  | ({ type: "error"; operation: TextPreviewRequest["type"] } & PreviewFailure);
