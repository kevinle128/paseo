import type { Method } from "../worker-rpc";

export type ImageDecodeFormat = "heif" | "tiff";

export interface ImageDecodeInput {
  readonly bytes: ArrayBuffer;
  readonly format: ImageDecodeFormat;
  /** Absolute URL of the copied heic-to file; the worker imports it only for "heif". */
  readonly heicDecoderUrl: string;
}

export interface ImageDecodeMethods {
  readonly decode: Method<ImageDecodeInput, { readonly png: Blob }>;
}

/**
 * The decoder a file needs when the browser cannot draw it: "heic" and "heif" are HEIF, "tif" and
 * "tiff" are TIFF, in any case. Every other extension is drawn by the platform, so it has none.
 */
export function imageDecodeFormat(extension: string): ImageDecodeFormat | null {
  switch (extension.toLowerCase()) {
    case "heic":
    case "heif":
      return "heif";
    case "tif":
    case "tiff":
      return "tiff";
    default:
      return null;
  }
}
