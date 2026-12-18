import { describe, expect, it } from "vitest";
import { getBuiltInLaunchOrder } from "./catalog";

describe("getBuiltInLaunchOrder", () => {
  it("offers only agents from a primary pane", () => {
    expect(getBuiltInLaunchOrder("primary")).toEqual(["agent"]);
  });

  it("offers the companion tools, and no agent, from a supporting pane", () => {
    expect(getBuiltInLaunchOrder("supporting")).toEqual([
      "terminal",
      "changes",
      "sideChat",
      "files",
      "browser",
      "pullRequest",
    ]);
  });
});
