// Ported from t3code (MIT), apps/web/src/components/files/documentPreviewXml.ts @ 5769aab5. See ../LICENSE.t3code
import { readImageDimensions } from "../office/image-dimensions";

/** The size of a raster image whose pixel count a browser may decode, or null. */
export function previewImageSize(bytes: Uint8Array) {
  const size = readImageDimensions(bytes);
  return size && size.width <= 16_777_216 / size.height ? size : null;
}

export function imageFits(bytes: Uint8Array) {
  return previewImageSize(bytes) !== null;
}
