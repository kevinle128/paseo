/*! Ported from t3code (MIT), apps/web/src/components/files/imageDecode.worker.ts @ 5769aab5. See ../LICENSE.t3code */
import { decode as decodeTiff, type TiffIfd } from "tiff";
import { throwIfAborted } from "../../file/abort-reason";
import { PreviewError } from "../preview-failure";
import { serveWorker, type WorkerScope } from "../worker-rpc";
import type { ImageDecodeMethods } from "./image-decode-protocol";

const MAX_PIXELS = 32_000_000;

function validateTiffMetadata(bytes: ArrayBuffer) {
  const view = new DataView(bytes);
  if (bytes.byteLength < 8) throw new PreviewError("tiffMetadataInvalid");
  const order = view.getUint16(0);
  const littleEndian = order === 0x4949;
  if (![0x4949, 0x4d4d].includes(order) || view.getUint16(2, littleEndian) !== 42)
    throw new PreviewError("tiffMetadataInvalid");
  const visited = new Set<number>();
  let entries = 0;
  let allocation = 0;
  const inspect = (offset: number, depth: number) => {
    if (depth > 8 || visited.has(offset) || offset < 8 || offset + 2 > bytes.byteLength)
      throw new PreviewError("tiffMetadataInvalid");
    visited.add(offset);
    const count = view.getUint16(offset, littleEndian);
    entries += count;
    if (entries > 2048 || offset + 2 + count * 12 + 4 > bytes.byteLength)
      throw new PreviewError("tiffMetadataTruncated");
    for (let index = 0; index < count; index++) {
      const entry = offset + 2 + index * 12;
      const tag = view.getUint16(entry, littleEndian);
      const type = view.getUint16(entry + 2, littleEndian);
      const values = view.getUint32(entry + 4, littleEndian);
      const width = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4][type];
      if (!width) throw new PreviewError("tiffMetadataType");
      const length = values * width;
      const start = length > 4 ? view.getUint32(entry + 8, littleEndian) : entry + 8;
      // The decoder retains a separate value for every tag, including aliases:
      // JS strings or arrays for ASCII and rationals, typed arrays otherwise.
      allocation += 64 + values * ([2, 5, 10].includes(type) ? 16 : width);
      if (start + length > bytes.byteLength || allocation > 8 * 1024 * 1024)
        throw new PreviewError("tiffMetadataTruncated");
      if (tag === 0x8769 || tag === 0x8825) {
        if ((type !== 4 && type !== 13) || values !== 1)
          throw new PreviewError("tiffMetadataPointer");
        inspect(view.getUint32(entry + 8, littleEndian), depth + 1);
      }
    }
  };
  inspect(view.getUint32(4, littleEndian), 0);
}

function dimensions(width: number, height: number) {
  if (!(width > 0 && height > 0) || width > 16384 || height > 16384 || width > MAX_PIXELS / height)
    throw new PreviewError("imageTooLarge");
}

function validateHeif(bytes: ArrayBuffer) {
  const view = new DataView(bytes);
  let found = false;
  let count = 0;
  const boxes = (start: number, end: number, depth: number) => {
    if (depth > 4) return;
    let offset = start;
    while (offset + 8 <= end) {
      if (++count > 2048) throw new PreviewError("imageMetadataTooLarge");
      let size = view.getUint32(offset);
      let header = 8;
      if (size === 1) {
        if (offset + 16 > end) throw new PreviewError("heifMetadataInvalid");
        const large = view.getBigUint64(offset + 8);
        if (large > BigInt(bytes.byteLength)) throw new PreviewError("heifMetadataInvalid");
        size = Number(large);
        header = 16;
      } else if (size === 0) size = end - offset;
      if (size < header || offset + size > end) throw new PreviewError("heifMetadataInvalid");
      const type = view.getUint32(offset + 4);
      if (type === 0x69737065) {
        if (size < header + 12) throw new PreviewError("heifDimensionsInvalid");
        dimensions(view.getUint32(offset + header + 4), view.getUint32(offset + header + 8));
        found = true;
      } else if (type === 0x6d657461 || type === 0x69707270 || type === 0x6970636f)
        boxes(offset + header + (type === 0x6d657461 ? 4 : 0), offset + size, depth + 1);
      offset += size;
    }
  };
  boxes(0, bytes.byteLength, 0);
  if (!found) throw new PreviewError("heifNoDimensions");
}

// Count LZW output without building strings before the decoder allocates its strip buffer.
function validateLzw(bytes: Uint8Array, limit: number) {
  const lengths = new Uint16Array(4096).fill(1, 0, 256);
  let bits = 9;
  let bit = 0;
  let next = 258;
  let previous = 0;
  let total = 0;
  let first = true;
  while (bit + bits <= bytes.length * 8) {
    let code = 0;
    for (let index = 0; index < bits; index++, bit++)
      code = (code << 1) | ((bytes[bit >> 3]! >> (7 - (bit & 7))) & 1);
    // The format starts every strip with a clear code. The decoder, unlike this count, adds a table
    // entry for a first code that is not one, and so widens its codes earlier than this count does.
    if (first && code !== 256) throw new PreviewError("tiffLzwInvalid");
    first = false;
    if (code === 257) return;
    if (code === 256) {
      bits = 9;
      next = 258;
      previous = 0;
      continue;
    }
    let length = 0;
    if (code < next) length = lengths[code]!;
    else if (code === next && previous) length = previous + 1;
    if (!length || (total += length) > limit) throw new PreviewError("tiffStripInvalidOrOversized");
    if (previous) {
      if (next >= 4096) throw new PreviewError("tiffLzwInvalid");
      lengths[next++] = previous + 1;
      if (next === (1 << bits) - 1 && bits < 12) bits++;
    }
    previous = length;
  }
  throw new PreviewError("tiffStripTruncated");
}

// Reads the inflated size of a deflate strip without keeping the output.
async function validateDeflateStrip(strip: Uint8Array<ArrayBuffer>, limit: number) {
  const reader = new Blob([strip])
    .stream()
    .pipeThrough(new DecompressionStream("deflate"))
    .getReader();
  let length = 0;
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      if ((length += chunk.value.length) > limit) throw new PreviewError("tiffStripOversized");
    }
  } finally {
    await reader.cancel();
  }
}

async function validateTiffStrip(
  strip: Uint8Array<ArrayBuffer>,
  compression: number,
  limit: number,
) {
  if (compression === 5) validateLzw(strip, limit);
  else if (compression === 8 || compression === 32946) await validateDeflateStrip(strip, limit);
  else if (compression !== 1) throw new PreviewError("tiffCompression");
}

async function validateTiffStrips(bytes: ArrayBuffer, image: TiffIfd) {
  const offsets = image.tiled ? image.tileOffsets : image.stripOffsets;
  const counts = image.tiled ? image.tileByteCounts : image.stripByteCounts;
  const width = image.tiled ? image.tileWidth! : image.width;
  const height = image.tiled ? image.tileHeight! : Math.min(image.rowsPerStrip, image.height);
  dimensions(width, height);
  const limit = width * height * image.components * (image.bitsPerSample / 8);
  // A malformed RowsPerStrip can be fractional; counting at least one row per strip caps strips at the image height.
  const max = image.tiled ? 2048 : Math.ceil(image.height / Math.max(1, height));
  if (!offsets?.length || offsets.length > max || counts?.length !== offsets.length)
    throw new PreviewError("tiffStripLayout");
  let expanded = 0;
  for (let index = 0; index < offsets.length; index++) {
    const offset = offsets[index]!;
    const size = counts[index]!;
    if (offset < 0 || size < 1 || offset + size > bytes.byteLength)
      throw new PreviewError("tiffStripInvalid");
    await validateTiffStrip(new Uint8Array(bytes, offset, size), image.compression, limit);
    // Bound repeated strips and padding as well as the visible image dimensions.
    expanded += limit;
    if (expanded > 256 * 1024 * 1024) throw new PreviewError("tiffDataTooLarge");
  }
}

// The only import of the HEIC decoder. A failed dynamic import carries the browser's raw message,
// with the internal URL in it, so the cause is dropped and the viewer shows the engine failure.
async function loadHeicTo(heicDecoderUrl: string): Promise<typeof import("heic-to/csp")> {
  try {
    return await import(/* @vite-ignore */ heicDecoderUrl);
  } catch {
    throw new PreviewError("engineUnreadable");
  }
}

async function canvasPng(
  width: number,
  height: number,
  paint: (context: OffscreenCanvasRenderingContext2D) => void,
  signal: AbortSignal,
) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new PreviewError("imageDecodingUnavailable");
  paint(context);
  throwIfAborted(signal);
  return await canvas.convertToBlob({ type: "image/png" });
}

async function decodeHeif(bytes: ArrayBuffer, heicDecoderUrl: string, signal: AbortSignal) {
  validateHeif(bytes);
  const { heicTo } = await loadHeicTo(heicDecoderUrl);
  throwIfAborted(signal);
  const bitmap = await heicTo({ blob: new Blob([bytes]), type: "bitmap" });
  try {
    // libheif may decode to a size other than the one the file declares.
    dimensions(bitmap.width, bitmap.height);
    return await canvasPng(
      bitmap.width,
      bitmap.height,
      (context) => context.drawImage(bitmap, 0, 0),
      signal,
    );
  } finally {
    bitmap.close();
  }
}

function validateTiffFormat(metadata: TiffIfd) {
  dimensions(metadata.width, metadata.height);
  if (metadata.orientation && metadata.orientation !== 1) throw new PreviewError("tiffOrientation");
  if (
    (metadata.tiled && metadata.components > 1) ||
    ![1, 2, 3, 4].includes(metadata.components) ||
    ![8, 16].includes(metadata.bitsPerSample) ||
    ![0, 1, 2, 3].includes(metadata.type)
  )
    throw new PreviewError("tiffColorFormat");
}

// Color is computed at the sample bit depth and only rounded to 8 bits when it is written.
// Associated alpha (ExtraSamples 1) stores premultiplied color; ImageData takes straight alpha.
function tiffRgba(image: TiffIfd) {
  const rgba = new Uint8ClampedArray(image.width * image.height * 4);
  const max = image.bitsPerSample === 16 ? 65535 : 255;
  const palette = image.palette;
  const alpha = image.alpha;
  // The tiff decoder inverts every WhiteIsZero sample, alpha included.
  const whiteIsZero = image.type === 0;
  const associated = alpha && image.associatedAlpha;
  for (let pixel = 0; pixel < image.width * image.height; pixel++) {
    const index = pixel * image.components;
    const value = alpha ? image.data[index + image.components - 1]! : max;
    const opacity = (whiteIsZero && alpha ? max - value : value) / max;
    // Dividing by the opacity unpremultiplies; opaque and unassociated pixels divide by 1.
    const divisor = associated && opacity > 0 && opacity < 1 ? opacity : 1;
    const out = pixel * 4;
    if (palette) {
      const color = palette[image.data[index]!] ?? [0, 0, 0];
      for (let channel = 0; channel < 3; channel++)
        rgba[out + channel] = color[channel]! / divisor / 257;
    } else if (image.type === 2) {
      const scale = 255 / max / divisor;
      for (let channel = 0; channel < 3; channel++)
        rgba[out + channel] = image.data[index + channel]! * scale;
    } else {
      // Unpremultiply the stored WhiteIsZero sample, then invert it for display.
      const sample = image.data[index]!;
      const gray = whiteIsZero ? max - (max - sample) / divisor : sample / divisor;
      rgba.fill((gray * 255) / max, out, out + 3);
    }
    rgba[out + 3] = opacity * 255;
  }
  return rgba;
}

async function decodeTiffImage(bytes: ArrayBuffer, signal: AbortSignal) {
  validateTiffMetadata(bytes);
  throwIfAborted(signal);
  const metadata = decodeTiff(bytes, { ignoreImageData: true, pages: [0] })[0];
  if (!metadata) throw new PreviewError("tiffNoImage");
  validateTiffFormat(metadata);
  await validateTiffStrips(bytes, metadata);
  throwIfAborted(signal);
  const image = decodeTiff(bytes, { pages: [0] })[0]!;
  const rgba = tiffRgba(image);
  return await canvasPng(
    image.width,
    image.height,
    (context) => context.putImageData(new ImageData(rgba, image.width, image.height), 0, 0),
    signal,
  );
}

serveWorker<ImageDecodeMethods>(globalThis as unknown as WorkerScope, {
  decode: async ({ bytes, format, heicDecoderUrl }, signal) => ({
    png:
      format === "heif"
        ? await decodeHeif(bytes, heicDecoderUrl, signal)
        : await decodeTiffImage(bytes, signal),
  }),
});
