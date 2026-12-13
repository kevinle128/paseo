// Ported from t3code (MIT), apps/web/src/components/files/officePreviewProtocol.ts @ 5769aab5. See ../LICENSE.t3code
import type { PagedDocument } from "../document/paged-document";
import type { PreviewFailure } from "../preview-failure";
import type { PreviewPassword, PreviewUnlock } from "../preview-unlock";
import type { OdsSheet, OpenDocumentKind } from "./open-document";

export interface OpenDocumentOpen {
  readonly type: "open";
  readonly kind: OpenDocumentKind;
  readonly bytes: ArrayBuffer;
}
export type OpenDocumentSheetRequest =
  | { readonly type: "sheet-page"; readonly sheet: number; readonly index: number }
  | { readonly type: "sheet-copy"; readonly sheet: number };
export type OpenDocumentWork = OpenDocumentOpen | OpenDocumentSheetRequest;
export type OpenDocumentRequest = PreviewUnlock | OpenDocumentWork;
/** The sheets of a workbook with the first page of rows of each; later pages come on request. */
export interface OdsWorkbook {
  readonly type: "ods";
  readonly sheets: readonly OdsSheet[];
}
export type OpenDocumentResult =
  | PreviewPassword
  | ({ readonly type: "error" } & PreviewFailure)
  | PagedDocument
  | OdsWorkbook
  | {
      readonly type: "sheet-page";
      readonly sheet: number;
      readonly index: number;
      readonly rows: string[][];
    }
  | { readonly type: "sheet-copy"; readonly sheet: number; readonly text: string };
