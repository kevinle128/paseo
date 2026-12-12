import { describe, expect, it } from "vitest";
import { previewReadMaxBytes } from "./read-cap";

describe("previewReadMaxBytes", () => {
  it("caps a remote file, lifts it after Load anyway or for the local daemon", () => {
    const cap = 50 * 1024 * 1024;

    expect(previewReadMaxBytes({ cap, lifted: false, local: false })).toBe(cap);
    expect(previewReadMaxBytes({ cap, lifted: true, local: false })).toBe(Infinity);
    expect(previewReadMaxBytes({ cap, lifted: false, local: true })).toBe(Infinity);
  });

  it("keeps a memory cap for the local daemon until Load anyway", () => {
    const cap = 100 * 1024 * 1024;

    expect(previewReadMaxBytes({ cap, lifted: false, local: true, appliesLocally: true })).toBe(
      cap,
    );
    expect(previewReadMaxBytes({ cap, lifted: true, local: true, appliesLocally: true })).toBe(
      Infinity,
    );
  });
});
