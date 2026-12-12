// Ported from t3code (MIT), apps/web/src/components/files/officePreviewProtocol.ts @ 5769aab5. See ../LICENSE.t3code
import type { PreviewFailure } from "../preview-failure";
import type { PreviewPassword, PreviewUnlock } from "../preview-unlock";

/** The Office Open XML formats the prepare worker takes. */
export type OpenXmlKind = "docx" | "xlsx" | "pptx";

export const OFFICE_PREVIEW_MAX_ROWS = 250_000;
export const OFFICE_PREVIEW_MAX_COLUMNS = 1024;

/** Workbook settings used by the preview worker. */
// oxlint-disable-next-line typescript/consistent-type-definitions -- stays line for line with its source
export type WorkbookView = {
  /** The default cell style's widest digit, in CSS pixels. */
  readonly digitWidth: number;
  /** The theme's heading and body fonts, which chart text names as `+mj-lt` and `+mn-lt`. */
  readonly themeFonts: { readonly major: string; readonly minor: string };
};

export type OfficePrepareRequest =
  | PreviewUnlock
  | { readonly type: "open"; readonly kind: OpenXmlKind; readonly bytes: ArrayBuffer };

export type OfficePrepareResult =
  | PreviewPassword
  | ({ readonly type: "error" } & PreviewFailure)
  | {
      readonly type: "prepared";
      readonly kind: OpenXmlKind;
      readonly bytes: ArrayBuffer;
      readonly truncated: boolean;
      /** For a workbook; undefined for other files. */
      readonly view: WorkbookView | undefined;
    };
