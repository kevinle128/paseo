import { describe, expect, it } from "vitest";
import type { PluginAttachmentItem } from "@getpaseo/plugin";
import { resolveGroupHeaders, statusBadgeVariant } from "./picker-options";

function item(id: string, group?: string): PluginAttachmentItem {
  return {
    id,
    identifier: id,
    title: id,
    url: `https://example.com/${id}`,
    text: id,
    resourceType: "task",
    ...(group === undefined ? {} : { group }),
  };
}

describe("resolveGroupHeaders", () => {
  it("puts a header on the first shown row of each run of equal groups", () => {
    const headers = resolveGroupHeaders({
      shownItems: [item("a", "One"), item("b", "One"), item("c", "Two"), item("d", "One")],
      wantsPaneContext: true,
    });

    expect([...headers]).toEqual([
      ["a", "One"],
      ["c", "Two"],
      ["d", "One"],
    ]);
  });

  it("moves the header to the next shown row when the first row of a group is gone", () => {
    const all = [item("a", "One"), item("b", "One"), item("c", "Two")];
    const shown = all.filter((candidate) => candidate.id !== "a");

    const headers = resolveGroupHeaders({ shownItems: shown, wantsPaneContext: true });

    expect([...headers]).toEqual([
      ["b", "One"],
      ["c", "Two"],
    ]);
  });

  it("shows no header for a source without wantsPaneContext", () => {
    const headers = resolveGroupHeaders({
      shownItems: [item("a", "One")],
      wantsPaneContext: false,
    });

    expect(headers.size).toBe(0);
  });

  it("starts a new run after a row without a group", () => {
    const headers = resolveGroupHeaders({
      shownItems: [item("a", "One"), item("b"), item("c", "One")],
      wantsPaneContext: true,
    });

    expect([...headers]).toEqual([
      ["a", "One"],
      ["c", "One"],
    ]);
  });
});

describe("statusBadgeVariant", () => {
  it("maps tones to badge variants, neutral by default", () => {
    expect(statusBadgeVariant(undefined)).toBe("muted");
    expect(statusBadgeVariant("neutral")).toBe("muted");
    expect(statusBadgeVariant("running")).toBe("running");
    expect(statusBadgeVariant("success")).toBe("success");
    expect(statusBadgeVariant("warning")).toBe("warning");
    expect(statusBadgeVariant("error")).toBe("error");
  });
});
