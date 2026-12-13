import { describe, expect, it } from "vitest";
import { base64ImageFits, htmlImagesFit } from "./image-fit";

/** A PNG signature and IHDR chunk of the given size; enough for the dimension reader. */
function pngHeader(width: number, height: number): string {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return btoa(String.fromCharCode(...bytes));
}

describe("image size bound", () => {
  it("accepts an image within 16,777,216 pixels and rejects a larger one", () => {
    expect(base64ImageFits(pngHeader(4096, 4096))).toBe(true);
    expect(base64ImageFits(pngHeader(4097, 4096))).toBe(false);
  });

  it("rejects text that is not base64", () => {
    expect(base64ImageFits("not base64!")).toBe(false);
  });

  it("checks data images inside HTML, also behind entity-encoded attributes", () => {
    const small = `<img src="data:image/png;base64,${pngHeader(2, 3)}">`;
    const huge = `<img src="data:image/png;base64,${pngHeader(12000, 12000)}">`;
    const encoded = `<img src="&#100ata:image/png;base64,${pngHeader(12000, 12000)}">`;
    expect(htmlImagesFit(small)).toBe(true);
    expect(htmlImagesFit(huge)).toBe(false);
    expect(htmlImagesFit(encoded)).toBe(false);
    expect(htmlImagesFit("<p>no images</p>")).toBe(true);
  });
});
