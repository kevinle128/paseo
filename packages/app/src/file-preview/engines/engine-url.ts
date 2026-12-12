/**
 * A worker, WASM or decoder file URL for a viewer's attempt: a new URL per Try again, the same URL
 * otherwise. A fresh URL leaves no doubt about a cached error response from the failed attempt.
 *
 * Only for file URLs. A folder prefix (a URL that ends in `/`, such as the pdf.js CMap and font
 * folders) gets file names appended by its reader, so a query would break those names; the reader
 * fetches them with `fetch`, which keeps no failed response, so they need no new URL.
 */
export function previewEngineUrl(url: string, attempt: number): string {
  if (url.endsWith("/")) {
    throw new Error(`A folder prefix cannot carry a retry query: ${url}`);
  }
  if (attempt === 0) return url;
  return `${url}${url.includes("?") ? "&" : "?"}retry=${attempt}`;
}
