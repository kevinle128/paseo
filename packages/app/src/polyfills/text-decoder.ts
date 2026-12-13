// Ported from t3code (MIT), apps/mobile/src/features/files/text-decoder-polyfill.ts @ 5769aab5. See ../file-panels/preview/LICENSE.t3code
import { TextDecoder as SpecTextDecoder } from "@exodus/bytes/encoding.js";

const UTF8_LABELS = new Set(["utf-8", "utf8", "unicode-1-1-utf-8"]);

function isUtf8Label(label: string | undefined): boolean {
  return label === undefined || UTF8_LABELS.has(label.trim().toLowerCase());
}

/**
 * Hermes rejects legacy labels such as GB18030, so GBK and CP949 text could not be decoded. Every
 * UTF-8 decoder, fatal or not, keeps the installed one, so the transport packages are unchanged;
 * any other label gets a WHATWG-complete decoder. t3code falls back only when the native
 * constructor throws, but GPUI's decoder accepts every label and would decode GBK as UTF-8.
 */
export function polyfillTextDecoder(): void {
  globalThis.TextDecoder = new Proxy(globalThis.TextDecoder, {
    construct(NativeTextDecoder, args: ConstructorParameters<typeof TextDecoder>) {
      if (isUtf8Label(args[0])) return new NativeTextDecoder(...args);
      return new SpecTextDecoder(...args);
    },
  });
}
