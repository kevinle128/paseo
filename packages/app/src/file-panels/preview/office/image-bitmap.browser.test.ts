import { describe, expect, test } from "vitest";
import { officeImageBitmap } from "./image-bitmap";

/** A PNG signature and header that claim a size; no pixel data follows. */
function pngHeader(width: number, height: number): Blob {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes[24] = 8;
  bytes[25] = 6;
  return new Blob([bytes], { type: "image/png" });
}

describe("embedded Word images", () => {
  test("an image whose header claims too many pixels is refused before it decodes", async () => {
    await expect(officeImageBitmap(pngHeader(12_000, 12_000))).rejects.toThrow(
      "This embedded image exceeds the preview pixel limit.",
    );
  });

  test("an ordinary image decodes at its own size", async () => {
    const canvas = new OffscreenCanvas(2, 3);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("2d canvas is unavailable");
    context.fillStyle = "#000";
    context.fillRect(0, 0, 2, 3);

    const bitmap = await officeImageBitmap(await canvas.convertToBlob({ type: "image/png" }));

    expect({ width: bitmap.width, height: bitmap.height }).toEqual({ width: 2, height: 3 });
    bitmap.close();
  });
});
