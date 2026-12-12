import { PluginFileTooLargeError } from "@getpaseo/plugin/client";
import { describe, expect, it } from "vitest";
import { previewDownloadFailure, previewFailure } from "./preview-failure";

describe("a plugin file read past its cap", () => {
  it("is a documentTooLarge failure with its size", () => {
    const error = new PluginFileTooLargeError(20, 10);

    expect(previewDownloadFailure(error)).toMatchObject({
      code: "documentTooLarge",
      sizeBytes: 20,
    });
    expect(previewFailure(error, "fileLoadFailed")).toEqual({
      code: "documentTooLarge",
      message: "documentTooLarge",
      sizeBytes: 20,
    });
  });

  it("passes an unknown size through", () => {
    const error = new PluginFileTooLargeError(undefined, 10);

    expect(previewDownloadFailure(error)?.sizeBytes).toBeUndefined();
    expect(previewFailure(error, "fileLoadFailed").sizeBytes).toBeUndefined();
  });

  it("leaves other errors as they were", () => {
    expect(previewDownloadFailure(new Error("disk went away"))).toBeNull();
    expect(previewFailure(new Error("disk went away"), "fileLoadFailed")).toEqual({
      message: "disk went away",
    });
  });
});
