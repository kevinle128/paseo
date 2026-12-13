/** Packs 9-bit LZW codes, most significant bit first. */
export function packLzwCodes(codes: readonly number[]): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(Math.ceil((codes.length * 9) / 8));
  codes.forEach((code, index) => {
    for (let bit = 0; bit < 9; bit += 1) {
      const position = index * 9 + bit;
      if ((code >> (8 - bit)) & 1) bytes[position >> 3]! |= 0x80 >> (position & 7);
    }
  });
  return bytes;
}

/**
 * A little-endian TIFF with one uncompressed strip: 8-bit BlackIsZero gray, every pixel `value`
 * (128 by default). `strip` replaces the pixel bytes with already compressed data, and
 * `compression` is the TIFF compression code that goes with it. `padTo` appends zero bytes after the pixels until the file has that size; the
 * decoder ignores bytes outside the strips. The array owns its buffer.
 */
export function buildGrayTiff(
  width: number,
  height: number,
  options: { value?: number; padTo?: number; compression?: number; strip?: Uint8Array } = {},
): Uint8Array<ArrayBuffer> {
  const entries = 9;
  const pixelsOffset = 8 + 2 + entries * 12 + 4;
  const pixelCount = options.strip?.length ?? width * height;
  const bytes = new Uint8Array(Math.max(pixelsOffset + pixelCount, options.padTo ?? 0));
  const view = new DataView(bytes.buffer);
  view.setUint16(0, 0x4949);
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  view.setUint16(8, entries, true);
  const LONG = 4;
  const SHORT = 3;
  const tags: ReadonlyArray<readonly [tag: number, type: number, value: number]> = [
    [256, LONG, width],
    [257, LONG, height],
    [258, SHORT, 8],
    [259, SHORT, options.compression ?? 1],
    [262, SHORT, 1],
    [273, LONG, pixelsOffset],
    [277, SHORT, 1],
    [278, LONG, height],
    [279, LONG, pixelCount],
  ];
  tags.forEach(([tag, type, value], index) => {
    const entry = 10 + index * 12;
    view.setUint16(entry, tag, true);
    view.setUint16(entry + 2, type, true);
    view.setUint32(entry + 4, 1, true);
    if (type === SHORT) view.setUint16(entry + 8, value, true);
    else view.setUint32(entry + 8, value, true);
  });
  if (options.strip) bytes.set(options.strip, pixelsOffset);
  else bytes.fill(options.value ?? 128, pixelsOffset, pixelsOffset + pixelCount);
  return bytes;
}
