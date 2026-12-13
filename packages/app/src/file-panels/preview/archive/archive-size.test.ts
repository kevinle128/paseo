import { describe, expect, it } from "vitest";
import { formatArchiveSize } from "./archive-size";

describe("formatArchiveSize", () => {
  it("names an empty size", () => {
    expect(formatArchiveSize(0, "en")).toEqual({ key: "sizeZero", size: "0" });
  });

  it("rounds up to whole kilobytes under 1 MB", () => {
    expect(formatArchiveSize(1536, "en")).toEqual({ key: "sizeKilobytes", size: "2" });
    expect(formatArchiveSize(1, "en")).toEqual({ key: "sizeKilobytes", size: "1" });
  });

  it("uses the locale's decimal separator for megabytes", () => {
    expect(formatArchiveSize(1.5 * 1024 * 1024, "fr")).toEqual({
      key: "sizeMegabytes",
      size: "1,5",
    });
    expect(formatArchiveSize(1.5 * 1024 * 1024, "en")).toEqual({
      key: "sizeMegabytes",
      size: "1.5",
    });
  });

  it("moves 1023.5 KB to megabytes", () => {
    expect(formatArchiveSize(1023.5 * 1024, "en")).toEqual({ key: "sizeMegabytes", size: "1.0" });
  });
});
