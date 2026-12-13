// Ported from t3code (MIT), apps/web/src/components/files/archiveImageUrl.ts @ 5769aab5. See ../LICENSE.t3code
import { isWeb } from "@/constants/platform";
import { bytesToBase64 } from "../../file/daemon-session";
import { hostPreviewMimeTypeFromExtension } from "../kind";

export interface ArchiveImageUrl {
  readonly url: string;
  readonly revoke: () => void;
}

/**
 * A URL an image drawer can show for an image taken out of an archive. SVG uses a data: URL, which
 * has an opaque origin wherever it is opened. Other types use a blob: URL on the web and a data:
 * URL on native, where a blob: URL is not readable by the image view.
 */
export function archiveImageUrl(path: string, bytes: Uint8Array<ArrayBuffer>): ArchiveImageUrl {
  const mimeType =
    hostPreviewMimeTypeFromExtension(path.slice(path.lastIndexOf("."))) ??
    "application/octet-stream";
  if (!isWeb || mimeType === "image/svg+xml") {
    return { url: `data:${mimeType};base64,${bytesToBase64(bytes)}`, revoke: () => undefined };
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  return { url, revoke: () => URL.revokeObjectURL(url) };
}
