/**
 * Strict UTF-8 without a leading byte order mark, or null for malformed bytes. With `truncated`, an
 * incomplete sequence at the end is dropped instead of failing.
 */
export function decodeUtf8Strict(bytes: Uint8Array, truncated: boolean): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: truncated });
  } catch {
    return null;
  }
}
