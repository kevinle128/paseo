import { describe, expect, it } from "vitest";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { resolveRecapThinkingOptionId } from "./recap-thinking";

function entry(models: NonNullable<ProviderSnapshotEntry["models"]>): ProviderSnapshotEntry {
  return { provider: "codex", label: "Codex", status: "ready", enabled: true, models };
}

function model(id: string, thinking: string[]) {
  return {
    provider: "codex",
    id,
    label: id,
    thinkingOptions: thinking.map((thinkingId) => ({ id: thinkingId, label: thinkingId })),
  };
}

describe("resolveRecapThinkingOptionId", () => {
  const entries = [entry([model("luna", ["medium", "low"]), model("plain", [])])];

  it("keeps the stored option when the chosen model offers it", () => {
    expect(
      resolveRecapThinkingOptionId({
        entries,
        provider: "codex",
        model: "luna",
        storedThinkingOptionId: "medium",
      }),
    ).toBe("medium");
  });

  it("falls back to low when nothing valid is stored", () => {
    expect(
      resolveRecapThinkingOptionId({
        entries,
        provider: "codex",
        model: "luna",
        storedThinkingOptionId: undefined,
      }),
    ).toBe("low");
  });

  it("drops a stored option the chosen model does not offer", () => {
    expect(
      resolveRecapThinkingOptionId({
        entries,
        provider: "codex",
        model: "plain",
        storedThinkingOptionId: "medium",
      }),
    ).toBeUndefined();
  });

  it("returns nothing when the catalogue has not loaded the model", () => {
    expect(
      resolveRecapThinkingOptionId({
        entries: undefined,
        provider: "codex",
        model: "luna",
        storedThinkingOptionId: "low",
      }),
    ).toBeUndefined();
  });
});
