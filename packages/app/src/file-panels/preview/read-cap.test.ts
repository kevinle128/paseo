import { describe, expect, it } from "vitest";
import { previewReadMaxBytes } from "./read-cap";

describe("previewReadMaxBytes", () => {
  it("caps a remote file, lifts it after Load anyway or for the local daemon", () => {
    const cap = 50 * 1024 * 1024;

    expect(previewReadMaxBytes({ cap, lifted: false, local: false })).toBe(cap);
    expect(previewReadMaxBytes({ cap, lifted: true, local: false })).toBe(Infinity);
    expect(previewReadMaxBytes({ cap, lifted: false, local: true })).toBe(Infinity);
  });
});
