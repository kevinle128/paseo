// Ported from t3code (MIT), apps/web/src/components/files/documentPreviewXml.ts, apps/web/src/components/files/extendedDocumentPreview.ts @ 5769aab5. See ../LICENSE.t3code
import { decodeHTMLAttribute } from "entities";
import {
  IMAGE_DIMENSIONS_HEADER_BYTES,
  readImageDimensions,
  type ImageDimensions,
} from "../office/image-dimensions";

/** The size of an image header the preview may decode: at most 16,777,216 pixels. */
export function previewImageSize(bytes: Uint8Array): ImageDimensions | null {
  const size = readImageDimensions(bytes);
  return size && size.width <= 16_777_216 / size.height ? size : null;
}

export function imageFits(bytes: Uint8Array): boolean {
  return previewImageSize(bytes) !== null;
}

function base64Bytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function base64ImageFits(base64: string): boolean {
  if (
    !/^[a-z\d+/]*={0,2}$/i.test(base64) ||
    base64.length % 4 === 1 ||
    (base64.endsWith("=") && base64.length % 4 !== 0)
  )
    return false;
  const prefix = base64.slice(0, 4 * Math.ceil(IMAGE_DIMENSIONS_HEADER_BYTES / 3));
  const header = base64Bytes(prefix);
  if (imageFits(header)) return true;
  // A JPEG frame header can follow any amount of metadata, past the prefix.
  return (
    prefix.length < base64.length &&
    header[0] === 0xff &&
    header[1] === 0xd8 &&
    imageFits(base64Bytes(base64))
  );
}

export function htmlImagesFit(html: string): boolean {
  // HTML attribute entities can obscure a data URL until the client parses it.
  for (const match of decodeHTMLAttribute(html).matchAll(
    /(?<=[\t\n\f\r "'/])src[\t\n\f\r ]*=[\t\n\f\r ]*(["'])[\t\n\f\r ]*data:image\/(?:png|jpe?g|gif|webp);base64,([a-z\d+/\t\n\f\r ]*(?:=[\t\n\f\r ]*){0,2})\1|data:image\/(?:png|jpe?g|gif|webp);base64,([a-z\d+/]*={0,2})/gi,
  ))
    if (!base64ImageFits(match[2]?.replaceAll(/[\t\n\f\r ]/g, "") ?? match[3]!)) return false;
  return true;
}
