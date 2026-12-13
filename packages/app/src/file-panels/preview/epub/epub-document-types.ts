import type { Ref } from "react";
import type { PreviewFailure } from "../preview-failure";
import type { EpubBook, EpubLocation } from "./epub-protocol";

export interface EpubDocumentHandle {
  unlock(password: string): void;
}

export type EpubDocumentEvent =
  | { type: "book"; book: EpubBook }
  | { type: "page"; index: number; title: string | undefined; failure: PreviewFailure | undefined }
  | { type: "password"; incorrect: boolean }
  | { type: "failure"; failure: PreviewFailure }
  | { type: "navigate"; location: EpubLocation };

export interface EpubDocumentProps {
  readonly bytes: Uint8Array;
  /** Try again count; web passes it to `previewEngineUrl`. */
  readonly attempt: number;
  readonly location: EpubLocation;
  readonly zoom: number;
  /** "<file name>: <chapter label>". */
  readonly frameTitle: string;
  readonly onEvent: (event: EpubDocumentEvent) => void;
  readonly ref?: Ref<EpubDocumentHandle>;
}
