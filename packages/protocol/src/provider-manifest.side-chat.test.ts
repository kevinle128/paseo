import { describe, expect, test } from "vitest";
import { supportsSideChat } from "./provider-manifest.js";

describe("supportsSideChat", () => {
  const bases: Record<string, string> = {
    "slp-claude-lead": "claude",
    "slp-claude-nested": "slp-claude-lead",
    "slp-codex-peer": "codex",
    "slp-pi-lead": "pi",
    "slp-devin-peer": "acp",
    "loop-a": "loop-b",
    "loop-b": "loop-a",
  };
  const extendsOf = (id: string) => bases[id];

  test("accepts claude and codex, and the providers that extend them at any depth", () => {
    for (const id of [
      "claude",
      "codex",
      "slp-claude-lead",
      "slp-claude-nested",
      "slp-codex-peer",
    ]) {
      expect(supportsSideChat(id, extendsOf)).toBe(true);
    }
  });

  test("refuses providers built on another adapter, unknown providers, and a loop", () => {
    for (const id of ["pi", "opencode", "slp-pi-lead", "slp-devin-peer", "unknown", "loop-a"]) {
      expect(supportsSideChat(id, extendsOf)).toBe(false);
    }
  });

  test("without a way to read the base, only the exact ids count", () => {
    expect(supportsSideChat("claude")).toBe(true);
    expect(supportsSideChat("slp-claude-lead")).toBe(false);
  });
});
