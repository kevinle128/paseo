import { describe, expect, it } from "vitest";
import {
  SESSION_RECAP_SAFE_MODES,
  isSessionRecapProviderSupported,
} from "./session-recap-providers.js";

describe("isSessionRecapProviderSupported", () => {
  it("accepts the providers that have a safe mode", () => {
    for (const provider of Object.keys(SESSION_RECAP_SAFE_MODES)) {
      expect(isSessionRecapProviderSupported(provider)).toBe(true);
    }
  });

  it("rejects other providers and names that only exist on Object.prototype", () => {
    expect(isSessionRecapProviderSupported("opencode")).toBe(false);
    expect(isSessionRecapProviderSupported("toString")).toBe(false);
  });
});
