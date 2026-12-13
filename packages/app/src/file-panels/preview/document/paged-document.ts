// Ported from t3code (MIT), apps/web/src/components/files/officePreviewProtocol.ts @ 5769aab5. See ../LICENSE.t3code

/** A document that the window shows one page, or one slide, at a time; each page is HTML for the page frame. */
export interface PagedDocument {
  readonly type: "document";
  readonly navigation: "page" | "slide";
  readonly pages: readonly { readonly title: string | undefined; readonly html: string }[];
}
