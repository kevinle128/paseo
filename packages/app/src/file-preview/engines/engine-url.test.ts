import { describe, expect, test } from "vitest";
import { previewEngineUrl } from "./engine-url";

describe("previewEngineUrl", () => {
  test("refuses a folder prefix", () => {
    expect(() => previewEngineUrl("/preview-engines/v1/pdfjs/wasm/", 1)).toThrow(
      "A folder prefix cannot carry a retry query",
    );
    expect(() => previewEngineUrl("/preview-engines/v1/pdfjs/wasm/", 0)).toThrow();
  });

  test("keeps the URL for the first attempt and adds retry for later ones", () => {
    expect(previewEngineUrl("/preview-engines/v1/xlsx/worker.js", 0)).toBe(
      "/preview-engines/v1/xlsx/worker.js",
    );
    expect(previewEngineUrl("/preview-engines/v1/xlsx/worker.js", 2)).toBe(
      "/preview-engines/v1/xlsx/worker.js?retry=2",
    );
    expect(previewEngineUrl("/preview-engines/v1/xlsx/worker.js?v=abc", 1)).toBe(
      "/preview-engines/v1/xlsx/worker.js?v=abc&retry=1",
    );
  });
});
