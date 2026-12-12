import { FileBytesUnavailableError } from "@getpaseo/client/internal/daemon-client";
import type { PreviewFailure } from "../preview-failure";

/**
 * The host-update text of an old host stays visible; every other read error shows the translated
 * text, not a raw socket message.
 */
export function videoReadFailure(error: unknown): PreviewFailure {
  if (error instanceof FileBytesUnavailableError) return { message: error.message };
  return { code: "fileLoadFailed", message: "fileLoadFailed" };
}
