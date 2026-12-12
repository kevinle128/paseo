// Ported from t3code (MIT), apps/web/src/components/files/documentPreviewXml.ts @ 5769aab5. See ../LICENSE.t3code

/** Escapes text for HTML element content and double-quoted attribute values. */
export const escape = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
