// iOS, Android and GPUI. The installed `TextDecoder` decodes in JavaScript (about 260 ms for 400 KB
// on Hermes, against about 11 ms for the engine's string builtins, see `src/utils/decode-utf8.native.ts`),
// and GPUI's decoder ignores `fatal`. The builtins are strict: `decodeURIComponent` rejects
// malformed, overlong and surrogate sequences.
const CHUNK_BYTES = 0x8000;

function isContinuation(byte: number): boolean {
  return byte >= 0x80 && byte <= 0xbf;
}

/** The length a lead byte announces, or 0 when the byte can never start a sequence. */
function sequenceLength(lead: number): number {
  if (lead >= 0xc2 && lead <= 0xdf) return 2;
  if (lead >= 0xe0 && lead <= 0xef) return 3;
  if (lead >= 0xf0 && lead <= 0xf4) return 4;
  return 0;
}

/** Whether `second` can follow `lead` in well-formed UTF-8. */
function validSecondByte(lead: number, second: number): boolean {
  if (lead === 0xe0) return second >= 0xa0 && second <= 0xbf;
  if (lead === 0xed) return second >= 0x80 && second <= 0x9f;
  if (lead === 0xf0) return second >= 0x90 && second <= 0xbf;
  if (lead === 0xf4) return second >= 0x80 && second <= 0x8f;
  return isContinuation(second);
}

/**
 * The bytes without an incomplete sequence at the end, as the streaming `TextDecoder` drops it.
 * Only a valid prefix is cut: an invalid tail stays, so the decode fails as it does on web.
 */
function withoutIncompleteTail(bytes: Uint8Array): Uint8Array {
  let leadIndex = bytes.length - 1;
  const earliest = Math.max(0, bytes.length - 4);
  while (leadIndex > earliest && isContinuation(bytes[leadIndex]!)) leadIndex--;
  if (leadIndex < 0) return bytes;
  const lead = bytes[leadIndex]!;
  const needed = sequenceLength(lead);
  const present = bytes.length - leadIndex;
  if (needed === 0 || needed <= present) return bytes;
  if (present > 1 && !validSecondByte(lead, bytes[leadIndex + 1]!)) return bytes;
  // Every byte after the second must be a continuation byte for the tail to be a valid prefix.
  for (let index = leadIndex + 2; index < bytes.length; index++) {
    if (!isContinuation(bytes[index]!)) return bytes;
  }
  return bytes.subarray(0, leadIndex);
}

/**
 * Strict UTF-8 without a leading byte order mark, or null for malformed bytes. With `truncated`, an
 * incomplete sequence at the end is dropped instead of failing.
 */
export function decodeUtf8Strict(bytes: Uint8Array, truncated: boolean): string | null {
  const whole = truncated ? withoutIncompleteTail(bytes) : bytes;
  let binary = "";
  for (let index = 0; index < whole.length; index += CHUNK_BYTES) {
    const chunk = whole.subarray(index, index + CHUNK_BYTES) as unknown as number[];
    binary += String.fromCharCode.apply(null, chunk);
  }
  let text: string;
  try {
    // escape() turns each byte above 0x7f into %XX, which decodeURIComponent reads as UTF-8.
    text = decodeURIComponent(escape(binary));
  } catch {
    return null;
  }
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
