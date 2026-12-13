// Ported from t3code (MIT), apps/web/src/components/files/imageDecode.browser.test.ts @ 5769aab5. See ../LICENSE.t3code
import { expect, it } from "vitest";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import { decodeImagePreview } from "./decode-image-preview.web";
import { photoHeicBytes } from "./test-photo-heic";
import { buildGrayTiff, packLzwCodes } from "./testing";

// The frame cannot import app code, so it speaks the worker protocol by hand: one `decode` request
// with id 1, answered by `{ id: 1, ok: true, value: { png }, transferred: [] }`.
const FRAME_DOCUMENT = `<!doctype html><meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self' blob:"><script>
  onmessage = ({ data }) => {
    const url = URL.createObjectURL(new Blob(['import ' + JSON.stringify(data.workerUrl)], { type: 'text/javascript' }));
    const worker = new Worker(url, { type: 'module' });
    worker.onmessage = ({ data: reply }) => {
      parent.postMessage(reply, '*');
      worker.terminate();
      URL.revokeObjectURL(url);
    };
    worker.onerror = (event) => parent.postMessage({ error: event.message }, '*');
    worker.postMessage({ id: 1, method: 'decode', input: { bytes: data.bytes, format: 'heif', heicDecoderUrl: data.heicDecoderUrl } }, [data.bytes]);
  };
</script>`;

interface FrameReply {
  error?: string;
  id?: number;
  ok?: boolean;
  transferred?: unknown[];
  value?: { png: Blob };
}

const SIGNAL = new AbortController().signal;

it("decodes HEIC in a worker started under a frame that allows only same-origin and blob scripts", async () => {
  // The files the copy script shipped, not a bundler's worker import.
  const engines = await ensurePreviewEngines();
  const workerUrl = new URL(engines.urls.imageDecodeWorker, location.href).href;
  const heicDecoderUrl = new URL(engines.urls.heicDecoder, location.href).href;
  const bytes = photoHeicBytes().buffer;
  const frame = document.createElement("iframe");
  frame.srcdoc = FRAME_DOCUMENT;
  const controller = new AbortController();
  try {
    const loaded = new Promise<void>((resolve) =>
      frame.addEventListener("load", () => resolve(), { once: true }),
    );
    document.body.append(frame);
    await loaded;
    const decoded = new Promise<FrameReply>((resolve) => {
      window.addEventListener(
        "message",
        (event) => {
          if (event.source === frame.contentWindow) resolve(event.data as FrameReply);
        },
        { signal: controller.signal },
      );
    });
    frame.contentWindow?.postMessage({ bytes, workerUrl, heicDecoderUrl }, "*", [bytes]);

    const reply = await decoded;

    expect(reply.error).toBeUndefined();
    expect(reply).toMatchObject({ id: 1, ok: true, transferred: [] });
    expect(reply.value?.png.type).toBe("image/png");
    const bitmap = await createImageBitmap(reply.value!.png);
    expect([bitmap.width, bitmap.height]).toEqual([128, 128]);
    bitmap.close();
  } finally {
    controller.abort();
    frame.remove();
  }
}, 60_000);

function setEntry(view: DataView, index: number, [tag, type, count, value]: number[]) {
  const entry = 10 + index * 12;
  view.setUint16(entry, tag!, true);
  view.setUint16(entry + 2, type!, true);
  view.setUint32(entry + 4, count!, true);
  if (type === 3) view.setUint16(entry + 8, value!, true);
  else view.setUint32(entry + 8, value!, true);
}

async function pngSize(blob: Blob): Promise<[number, number]> {
  const bitmap = await createImageBitmap(blob);
  try {
    return [bitmap.width, bitmap.height];
  } finally {
    bitmap.close();
  }
}

it("decodes a TIFF with one strip per row and rejects strips beyond its rows", async () => {
  // libtiff's default 8 KB strips hold one row of a 4K RGB image, so strips track height.
  const rows = 2049;
  const pixels = 122 + rows * 8;
  const bytes = new ArrayBuffer(pixels + rows);
  const view = new DataView(bytes);
  view.setUint16(0, 0x4949);
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  const tags = [
    [256, 3, 1, 1],
    [257, 3, 1, rows],
    [258, 3, 1, 8],
    [259, 3, 1, 1],
    [262, 3, 1, 1],
    [273, 4, rows, 122],
    [277, 3, 1, 1],
    [278, 3, 1, 1],
    [279, 4, rows, 122 + rows * 4],
  ];
  view.setUint16(8, tags.length, true);
  tags.forEach((tag, index) => setEntry(view, index, tag!));
  for (let row = 0; row < rows; row++) {
    view.setUint32(122 + row * 4, pixels + row, true);
    view.setUint32(122 + (rows + row) * 4, 1, true);
  }

  view.setUint16(10 + 7 * 12 + 8, 1, true);
  const oneRowPerStrip = await decodeImagePreview(new Uint8Array(bytes.slice(0)), "tiff", {
    signal: SIGNAL,
    attempt: 0,
  });
  expect(await pngSize(oneRowPerStrip)).toEqual([1, rows]);

  view.setUint16(10 + 7 * 12 + 8, 2, true);
  await expect(
    decodeImagePreview(new Uint8Array(bytes.slice(0)), "tiff", { signal: SIGNAL, attempt: 0 }),
  ).rejects.toMatchObject({ code: "tiffStripLayout" });
}, 60_000);

/** A 1x1 TIFF whose `copies` tags each point at one 550 KiB value of `type`. */
function tiffWithProfile(type: number, copies: number): Uint8Array<ArrayBuffer> {
  const profile = 550 * 1024;
  const tags = [
    [256, 3, 1, 1],
    [257, 3, 1, 1],
    [258, 3, 1, 8],
    [259, 3, 1, 1],
    [262, 3, 1, 1],
    [273, 4, 1, 0],
    [277, 3, 1, 1],
    [278, 3, 1, 1],
    [279, 4, 1, 1],
    ...Array.from({ length: copies }, (_, copy) => [34675 + copy, type, profile, 0]),
  ];
  const data = 14 + tags.length * 12;
  tags[5]![3] = data;
  for (const tag of tags.slice(9)) tag[3] = data + 1;
  const bytes = new ArrayBuffer(data + 1 + profile);
  const view = new DataView(bytes);
  view.setUint16(0, 0x4949);
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  view.setUint16(8, tags.length, true);
  tags.forEach((tag, index) => setEntry(view, index, tag));
  return new Uint8Array(bytes);
}

it("decodes a TIFF with a large ICC profile and still caps aliased metadata", async () => {
  // LUT-based ICC profiles often exceed 512 KiB; aliases of one profile retain one copy each.
  const options = { signal: SIGNAL, attempt: 0 };

  const single = await decodeImagePreview(tiffWithProfile(7, 1), "tiff", options);
  expect(await pngSize(single)).toEqual([1, 1]);
  await expect(decodeImagePreview(tiffWithProfile(7, 15), "tiff", options)).rejects.toMatchObject({
    code: "tiffMetadataTruncated",
  });
  await expect(decodeImagePreview(tiffWithProfile(2, 1), "tiff", options)).rejects.toMatchObject({
    code: "tiffMetadataTruncated",
  });
}, 60_000);

it("decodes a TIFF strip that starts with a clear code and rejects one that does not", async () => {
  const options = { signal: SIGNAL, attempt: 0 };
  // Codes: clear, one literal pixel, end of information. The second stream skips the clear code,
  // so a decoder would widen its codes earlier than a count that assumes the first code is a clear.
  const valid = packLzwCodes([256, 128, 257]);
  const withoutClear = packLzwCodes([128, 128, 257]);

  const decoded = await decodeImagePreview(
    buildGrayTiff(1, 1, { compression: 5, strip: valid }),
    "tiff",
    options,
  );
  expect(await pngSize(decoded)).toEqual([1, 1]);
  await expect(
    decodeImagePreview(
      buildGrayTiff(1, 1, { compression: 5, strip: withoutClear }),
      "tiff",
      options,
    ),
  ).rejects.toMatchObject({ code: "tiffLzwInvalid" });
}, 60_000);

it("rejects a deflate TIFF strip that inflates past the size its image declares", async () => {
  const inflated = new Blob([new Uint8Array(1024 * 1024)])
    .stream()
    .pipeThrough(new CompressionStream("deflate"));
  const strip = new Uint8Array(await new Response(inflated).arrayBuffer());

  await expect(
    decodeImagePreview(buildGrayTiff(1, 1, { compression: 8, strip }), "tiff", {
      signal: SIGNAL,
      attempt: 0,
    }),
  ).rejects.toMatchObject({ code: "tiffStripOversized" });
}, 60_000);

/**
 * A 1x1 gray TIFF with one alpha sample whose ExtraSamples value is `extraSamples`.
 * `photometric` 0 is WhiteIsZero and 1 is BlackIsZero; `bits` is 8 or 16.
 */
function grayAlphaTiff(
  gray: number,
  alpha: number,
  extraSamples: number,
  { photometric = 1, bits = 8 }: { photometric?: number; bits?: number } = {},
): Uint8Array<ArrayBuffer> {
  const sampleBytes = bits / 8;
  const tags = [
    [256, 3, 1, 1],
    [257, 3, 1, 1],
    [258, 3, 2, bits],
    [259, 3, 1, 1],
    [262, 3, 1, photometric],
    [273, 4, 1, 0],
    [277, 3, 1, 2],
    [278, 3, 1, 1],
    [279, 4, 1, 2 * sampleBytes],
    [338, 3, 1, extraSamples],
  ];
  const data = 14 + tags.length * 12;
  tags[5]![3] = data;
  const bytes = new ArrayBuffer(data + 2 * sampleBytes);
  const view = new DataView(bytes);
  view.setUint16(0, 0x4949);
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  view.setUint16(8, tags.length, true);
  tags.forEach((tag, index) => setEntry(view, index, tag));
  // BitsPerSample holds two SHORT values inline; setEntry writes the first.
  view.setUint16(10 + 2 * 12 + 10, bits, true);
  if (bits === 16) {
    view.setUint16(data, gray, true);
    view.setUint16(data + 2, alpha, true);
  } else {
    view.setUint8(data, gray);
    view.setUint8(data + 1, alpha);
  }
  return new Uint8Array(bytes);
}

async function firstPixel(blob: Blob): Promise<number[]> {
  const bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none" });
  try {
    const canvas = new OffscreenCanvas(1, 1);
    const context = canvas.getContext("2d")!;
    context.drawImage(bitmap, 0, 0);
    return Array.from(context.getImageData(0, 0, 1, 1).data);
  } finally {
    bitmap.close();
  }
}

it("unpremultiplies associated TIFF alpha and keeps unassociated alpha as stored", async () => {
  const options = { signal: SIGNAL, attempt: 0 };

  const associated = await firstPixel(
    await decodeImagePreview(grayAlphaTiff(64, 128, 1), "tiff", options),
  );
  expect(associated[3]).toBe(128);
  expect(Math.abs(associated[0]! - 128)).toBeLessThanOrEqual(2);

  const unassociated = await firstPixel(
    await decodeImagePreview(grayAlphaTiff(64, 128, 2), "tiff", options),
  );
  expect(unassociated[3]).toBe(128);
  expect(Math.abs(unassociated[0]! - 64)).toBeLessThanOrEqual(2);
}, 60_000);

it("unpremultiplies a stored WhiteIsZero sample before inverting it", async () => {
  const options = { signal: SIGNAL, attempt: 0 };

  // Stored gray 128 at half opacity is full darkness: black at half opacity.
  const eight = await firstPixel(
    await decodeImagePreview(grayAlphaTiff(128, 128, 1, { photometric: 0 }), "tiff", options),
  );
  expect(eight[3]).toBe(128);
  expect(eight[0]!).toBeLessThanOrEqual(2);

  const sixteen = await firstPixel(
    await decodeImagePreview(
      grayAlphaTiff(32768, 32768, 1, { photometric: 0, bits: 16 }),
      "tiff",
      options,
    ),
  );
  expect(sixteen[3]).toBe(128);
  expect(sixteen[0]!).toBeLessThanOrEqual(2);

  // Stored gray 64 at half opacity is stored straight gray 128, displayed as 255 - 128. A second
  // unpremultiply would saturate the stored sample and display black instead.
  const mid = await firstPixel(
    await decodeImagePreview(grayAlphaTiff(64, 128, 1, { photometric: 0 }), "tiff", options),
  );
  expect(mid[3]).toBe(128);
  expect(Math.abs(mid[0]! - 127)).toBeLessThanOrEqual(2);
}, 60_000);

it("unpremultiplies 16-bit associated alpha from the full-precision sample", async () => {
  // Gray 4240 at alpha 8097 is straight gray 134. Rounding both to 8 bits first gives 129.
  const pixel = await firstPixel(
    await decodeImagePreview(grayAlphaTiff(4240, 8097, 1, { bits: 16 }), "tiff", {
      signal: SIGNAL,
      attempt: 0,
    }),
  );
  expect(pixel[3]).toBe(32);
  // A second unpremultiply would saturate at 255, so the value is bounded on both sides.
  expect(pixel[0]!).toBeGreaterThanOrEqual(132);
  expect(pixel[0]!).toBeLessThanOrEqual(136);
}, 60_000);

/** A 1x1 8-bit RGB TIFF with one alpha sample whose ExtraSamples value is `extraSamples`. */
function rgbaTiff(
  [red, green, blue, alpha]: number[],
  extraSamples: number,
): Uint8Array<ArrayBuffer> {
  const tags = [
    [256, 3, 1, 1],
    [257, 3, 1, 1],
    [258, 3, 4, 0],
    [259, 3, 1, 1],
    [262, 3, 1, 2],
    [273, 4, 1, 0],
    [277, 3, 1, 4],
    [278, 3, 1, 1],
    [279, 4, 1, 4],
    [338, 3, 1, extraSamples],
  ];
  const bitsOffset = 14 + tags.length * 12;
  const data = bitsOffset + 8;
  tags[2]![3] = bitsOffset;
  tags[5]![3] = data;
  const bytes = new ArrayBuffer(data + 4);
  const view = new DataView(bytes);
  view.setUint16(0, 0x4949);
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  view.setUint16(8, tags.length, true);
  tags.forEach((tag, index) => setEntry(view, index, tag));
  for (let sample = 0; sample < 4; sample++) view.setUint16(bitsOffset + sample * 2, 8, true);
  [red, green, blue, alpha].forEach((value, sample) => view.setUint8(data + sample, value!));
  return new Uint8Array(bytes);
}

it("unpremultiplies associated RGBA TIFF color once and keeps unassociated color as stored", async () => {
  const options = { signal: SIGNAL, attempt: 0 };

  const associated = await firstPixel(
    await decodeImagePreview(rgbaTiff([32, 64, 16, 128], 1), "tiff", options),
  );
  expect(associated[3]).toBe(128);
  expect(Math.abs(associated[0]! - 64)).toBeLessThanOrEqual(2);
  expect(Math.abs(associated[1]! - 128)).toBeLessThanOrEqual(2);
  expect(Math.abs(associated[2]! - 32)).toBeLessThanOrEqual(2);

  const unassociated = await firstPixel(
    await decodeImagePreview(rgbaTiff([32, 64, 16, 128], 2), "tiff", options),
  );
  expect(unassociated.slice(0, 4)).toEqual([32, 64, 16, 128]);
}, 60_000);
