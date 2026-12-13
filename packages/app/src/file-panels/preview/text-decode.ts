// Ported from t3code (MIT), packages/shared/src/filePreview.ts, apps/web/src/components/files/fullFileText.ts @ 5769aab5. See ./LICENSE.t3code
import { createLegacyTextEncodingDetector, type LegacyTextEncoding } from "./legacy-text-encoding";
import { decodeUtf8Strict } from "./text-decode-utf8";

/** The first bytes a truncated text preview shows. */
export const FILE_TEXT_PREVIEW_MAX_BYTES = 1024 * 1024;

/** A legacy encoding decodes strictly or not at all; `stream` drops a character that a cut split. */
function decodeLegacyStrict(
  bytes: Uint8Array,
  encoding: LegacyTextEncoding,
  truncated: boolean,
): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: truncated });
  } catch {
    return null;
  }
}

/** Strict UTF-8, else the detected legacy encoding when the bytes decode strictly in it. */
function decodeStrictText(bytes: Uint8Array, truncated: boolean): string | null {
  const utf8 = decodeUtf8Strict(bytes, truncated);
  if (utf8 !== null) return utf8;
  const detector = createLegacyTextEncodingDetector();
  detector.push(bytes);
  return decodeLegacyStrict(bytes, detector.encoding(), truncated);
}

export type FileTextDecode =
  | { ok: true; text: string }
  | { ok: false; reason: "binary" | "notText" };

/**
 * Strict UTF-8, else a legacy encoding that decodes strictly. Lenient (the default) then falls
 * back to UTF-8 with U+FFFD. `strict` is for a file the daemon called binary: a NUL byte gives
 * "binary", and text in no supported encoding gives "notText". `truncated` marks bytes that a read
 * cut off, so a character split at the end is dropped, not an error.
 */
export function decodeFileText(
  bytes: Uint8Array,
  options: { strict?: boolean; truncated?: boolean } = {},
): FileTextDecode {
  const { strict = false, truncated = false } = options;
  if (strict && bytes.includes(0)) return { ok: false, reason: "binary" };
  const text = decodeStrictText(bytes, truncated);
  if (text !== null) return { ok: true, text };
  if (strict) return { ok: false, reason: "notText" };
  return { ok: true, text: new TextDecoder().decode(bytes, { stream: truncated }) };
}
