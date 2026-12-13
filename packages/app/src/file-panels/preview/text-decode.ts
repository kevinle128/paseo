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

/** The detected legacy encoding, when the bytes decode strictly in it. */
function decodeDetectedLegacy(bytes: Uint8Array, truncated: boolean): string | null {
  const detector = createLegacyTextEncodingDetector();
  detector.push(bytes);
  return decodeLegacyStrict(bytes, detector.encoding(), truncated);
}

/**
 * UTF-8 text with a few stray bytes: more than twice as many valid non-ASCII characters as
 * replacements. Legacy double-byte text rarely forms valid UTF-8 sequences, so it gives far more
 * replacements; a short run of it can still form a few (GBK "系统提示" gives three valid and two
 * replacements), so a near tie keeps the legacy decode.
 */
function isMostlyUtf8(text: string): boolean {
  let valid = 0;
  let replaced = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === 0xfffd) replaced++;
    else if (code >= 0x80 && !(code >= 0xdc00 && code <= 0xdfff)) valid++;
  }
  return valid > 2 * replaced;
}

/** The daemon's binary test: a share of control bytes, other than tab and line breaks, past 30%. */
function isControlHeavy(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return false;
  let control = 0;
  for (const byte of bytes) {
    if ((byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) || byte === 127) control++;
  }
  return control / bytes.length > 0.3;
}

export type FileTextDecode =
  | { ok: true; text: string }
  | { ok: false; reason: "binary" | "notText" };

/**
 * Strict UTF-8, else a legacy encoding that decodes strictly. Lenient (the default) keeps UTF-8
 * with U+FFFD when nearly all non-ASCII characters are valid UTF-8, and falls back to it when no legacy
 * encoding fits. `strict` is for a file the daemon called binary: a NUL byte or control-heavy
 * bytes give "binary", and text in no supported encoding gives "notText". `truncated` marks bytes
 * that a read cut off, so a character split at the end is dropped, not an error.
 */
export function decodeFileText(
  bytes: Uint8Array,
  options: { strict?: boolean; truncated?: boolean } = {},
): FileTextDecode {
  const { strict = false, truncated = false } = options;
  if (strict && (bytes.includes(0) || isControlHeavy(bytes))) {
    return { ok: false, reason: "binary" };
  }
  const utf8 = decodeUtf8Strict(bytes, truncated);
  if (utf8 !== null) return { ok: true, text: utf8 };
  // A file the daemon read as UTF-8 keeps its valid characters around a stray byte.
  const lenient = strict ? null : new TextDecoder().decode(bytes, { stream: truncated });
  if (lenient !== null && isMostlyUtf8(lenient)) return { ok: true, text: lenient };
  const legacy = decodeDetectedLegacy(bytes, truncated);
  if (legacy !== null) return { ok: true, text: legacy };
  if (lenient === null) return { ok: false, reason: "notText" };
  return { ok: true, text: lenient };
}
