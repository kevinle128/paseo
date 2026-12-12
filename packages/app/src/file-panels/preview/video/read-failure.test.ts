import { FileBytesUnavailableError } from "@getpaseo/client/internal/daemon-client";
import { describe, expect, it } from "vitest";
import { videoReadFailure } from "./read-failure";

describe("videoReadFailure", () => {
  it("shows the translated load failure for a read error", () => {
    expect(videoReadFailure(new Error("socket closed"))).toEqual({
      code: "fileLoadFailed",
      message: "fileLoadFailed",
    });
  });

  it("keeps the host-update text of an old host", () => {
    const error = new FileBytesUnavailableError("clip.mp4");
    expect(error.message).toContain("Update the host");
    expect(videoReadFailure(error)).toEqual({ message: error.message });
  });

  it("shows the translated load failure for a value that is not an error", () => {
    expect(videoReadFailure("x")).toEqual({ code: "fileLoadFailed", message: "fileLoadFailed" });
  });
});
