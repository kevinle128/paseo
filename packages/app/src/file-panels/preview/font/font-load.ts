// Ported from t3code (MIT), apps/web/src/components/files/FontViewer.tsx @ 5769aab5. See ../LICENSE.t3code
import { PreviewError } from "../preview-failure";

/** A font that is not checked and encoded in this time shows "The preview took too long". */
export const FONT_DECODE_TIMEOUT_MS = 30_000;

/**
 * Checks the bytes with the browser's font sanitizer, then returns them as a data URL for the
 * sandboxed specimen. Rejects with PreviewError("fontDamaged") when the browser refuses the font,
 * and with the signal's reason when the signal aborts.
 */
export async function loadFontDataUrl(bytes: Uint8Array, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  // A Uint8Array view can sit on a larger or shared buffer; the font gets its own copy.
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  try {
    await new FontFace("file-preview", buffer).load();
  } catch {
    throw new PreviewError("fontDamaged");
  }
  signal.throwIfAborted();
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(String(reader.result)), { once: true });
    reader.addEventListener("error", () => reject(new PreviewError("fontDamaged")), {
      once: true,
    });
    reader.readAsDataURL(new Blob([buffer]));
  });
  signal.throwIfAborted();
  return dataUrl;
}
