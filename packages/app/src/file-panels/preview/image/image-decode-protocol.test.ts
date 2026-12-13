import { describe, expect, it } from "vitest";
import { imageDecodeFormat } from "./image-decode-protocol";

describe("imageDecodeFormat", () => {
  it("sends HEIC and HEIF to the HEIF decoder in any case", () => {
    expect(imageDecodeFormat("heic")).toBe("heif");
    expect(imageDecodeFormat("HEIF")).toBe("heif");
  });

  it("sends TIF and TIFF to the TIFF decoder in any case", () => {
    expect(imageDecodeFormat("tif")).toBe("tiff");
    expect(imageDecodeFormat("TIFF")).toBe("tiff");
  });

  it("leaves the formats the browser draws without a decoder", () => {
    for (const extension of ["png", "bmp", "avif", "jfif", "ico", ""]) {
      expect(imageDecodeFormat(extension), extension).toBeNull();
    }
  });
});
