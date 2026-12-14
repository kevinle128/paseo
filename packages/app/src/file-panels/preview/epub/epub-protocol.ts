// Ported from t3code (MIT), apps/web/src/components/files/officePreviewProtocol.ts @ 5769aab5. See ../LICENSE.t3code
import type { PreviewFailure } from "../preview-failure";
import type { PreviewPassword, PreviewUnlock } from "../preview-unlock";

export interface EpubLocation {
  readonly index: number;
  readonly anchor?: string;
}
export interface EpubNarrationCue {
  readonly src: string;
  readonly begin: number;
  readonly end?: number;
  readonly anchor?: string;
}
export interface EpubPage {
  readonly html: string;
  readonly title?: string | undefined;
  readonly styles?: readonly { css: string; media: string }[];
  readonly htmlAttrs?: string | undefined;
  readonly bodyAttrs?: string | undefined;
  readonly fixed?: { width: number; height: number } | undefined;
  readonly imagePage?: boolean;
  readonly narration?: readonly EpubNarrationCue[];
}
// Every field that can be undefined is optional, because the book crosses a JSON bridge on
// native and `JSON.stringify` drops a property whose value is undefined.
export interface EpubBook {
  readonly first: number;
  readonly rtl: boolean;
  readonly chapters: readonly { title?: string | undefined; linear: boolean }[];
  readonly contents: readonly (EpubLocation & { title: string })[];
}

export type EpubRequest =
  | PreviewUnlock
  | { readonly type: "open"; readonly bytes: ArrayBuffer }
  | { readonly type: "epub-page"; readonly index: number };

export type EpubResult =
  | PreviewPassword
  | ({ readonly type: "error" } & PreviewFailure)
  | ({ readonly type: "epub" } & EpubBook)
  | {
      readonly type: "epub-page";
      readonly index: number;
      readonly result: EpubPage | PreviewFailure;
    };
