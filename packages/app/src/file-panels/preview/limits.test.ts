import { describe, expect, it } from "vitest";
import {
  BINARY_PREVIEW_MAX_BYTES,
  exceedsPreviewLimit,
  FONT_PREVIEW_MAX_BYTES,
  IMAGE_DECODE_MAX_BYTES,
  LARGE_TEXT_MAX_BYTES,
  OFFICE_PREVIEW_MAX_BYTES,
  PDF_PREVIEW_MAX_BYTES,
  previewByteLimit,
  TEXT_DOCUMENT_PREVIEW_MAX_BYTES,
} from "./limits";

describe("previewByteLimit", () => {
  it("gives each format family its own cap", () => {
    expect(previewByteLimit("docx")).toBe(OFFICE_PREVIEW_MAX_BYTES);
    expect(previewByteLimit("epub")).toBe(OFFICE_PREVIEW_MAX_BYTES);
    expect(previewByteLimit("rtf")).toBe(TEXT_DOCUMENT_PREVIEW_MAX_BYTES);
    expect(previewByteLimit("ipynb")).toBe(TEXT_DOCUMENT_PREVIEW_MAX_BYTES);
    expect(previewByteLimit("sqlite")).toBe(BINARY_PREVIEW_MAX_BYTES);
    expect(previewByteLimit("text")).toBe(LARGE_TEXT_MAX_BYTES);
    expect(previewByteLimit("font")).toBe(FONT_PREVIEW_MAX_BYTES);
    expect(previewByteLimit("pdf")).toBe(PDF_PREVIEW_MAX_BYTES);
    expect(FONT_PREVIEW_MAX_BYTES).toBe(10 * 1024 * 1024);
  });

  it("caps only the image formats that need a decoder, not the image kind", () => {
    expect(IMAGE_DECODE_MAX_BYTES).toBe(50 * 1024 * 1024);
    expect(previewByteLimit("image")).toBeNull();
  });

  it("has no cap for kinds the browser loads by URL", () => {
    expect(previewByteLimit("image")).toBeNull();
    expect(previewByteLimit("audio")).toBeNull();
  });

  it("has no cap for video, so a large video is never blocked", () => {
    expect(previewByteLimit("video")).toBeNull();
    expect(exceedsPreviewLimit("video", Number.MAX_SAFE_INTEGER)).toBe(false);
  });
});

describe("exceedsPreviewLimit", () => {
  it("is true only past the cap", () => {
    expect(exceedsPreviewLimit("rtf", TEXT_DOCUMENT_PREVIEW_MAX_BYTES)).toBe(false);
    expect(exceedsPreviewLimit("rtf", TEXT_DOCUMENT_PREVIEW_MAX_BYTES + 1)).toBe(true);
    expect(exceedsPreviewLimit("font", FONT_PREVIEW_MAX_BYTES)).toBe(false);
    expect(exceedsPreviewLimit("font", FONT_PREVIEW_MAX_BYTES + 1)).toBe(true);
  });

  it("does not block a file whose size is unknown or a kind with no cap", () => {
    expect(exceedsPreviewLimit("docx", undefined)).toBe(false);
    expect(exceedsPreviewLimit("image", Number.MAX_SAFE_INTEGER)).toBe(false);
  });
});
