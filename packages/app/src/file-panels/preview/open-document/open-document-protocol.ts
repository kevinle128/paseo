// Ported from t3code (MIT), apps/web/src/components/files/officePreviewProtocol.ts @ 5769aab5. See ../LICENSE.t3code
import type { PagedDocument } from "../document/paged-document";
import type { PreviewFailure } from "../preview-failure";
import type { PreviewPassword, PreviewUnlock } from "../preview-unlock";
import type { OpenDocumentKind } from "./open-document";

export interface OpenDocumentOpen {
  readonly type: "open";
  readonly kind: OpenDocumentKind;
  readonly bytes: ArrayBuffer;
}
export type OpenDocumentRequest = PreviewUnlock | OpenDocumentOpen;
export type OpenDocumentResult =
  | PreviewPassword
  | ({ readonly type: "error" } & PreviewFailure)
  | PagedDocument;
