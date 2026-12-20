import { describe, expect, it } from "vitest";
import {
  getPanelManifest,
  panelCanLaunchInPane,
  panelResourceKey,
  panelSupportsHost,
} from "@/panels/panel-manifest";

describe("panel manifest", () => {
  it("keeps agent kinds in the Main panel and every other kind in the Side panel", () => {
    for (const kind of ["agent", "provider_subagent", "draft", "setup"] as const) {
      expect(panelSupportsHost(kind, "main")).toBe(true);
      expect(panelSupportsHost(kind, "explorer")).toBe(false);
    }
    for (const kind of [
      "terminal",
      "browser",
      "changes_tree",
      "files",
      "file",
      "working_diff",
      "pull_request",
      "commit_diff",
      "side_chat",
    ] as const) {
      expect(panelSupportsHost(kind, "explorer")).toBe(true);
      expect(panelSupportsHost(kind, "main")).toBe(false);
    }
    expect(panelSupportsHost("new_tab", "main")).toBe(true);
    expect(panelSupportsHost("new_tab", "explorer")).toBe(true);
    expect(panelSupportsHost("plugin", "main")).toBe(true);
    expect(panelSupportsHost("plugin", "explorer")).toBe(true);
  });

  it("supports the sheet exactly for kinds with a compact sheet rule", () => {
    expect(panelSupportsHost("file", "sheet")).toBe(true);
    expect(panelSupportsHost("agent", "sheet")).toBe(true);
    expect(panelSupportsHost("provider_subagent", "sheet")).toBe(true);
    expect(panelSupportsHost("terminal", "sheet")).toBe(false);
    expect(panelSupportsHost("plugin", "sheet")).toBe(false);
  });

  it("lets navigation tabs hide their close button without losing their close action", () => {
    expect(getPanelManifest("files").showCloseButton).toBe(true);
    expect(getPanelManifest("changes_tree").showCloseButton).toBe(true);
    expect(getPanelManifest("agent").showCloseButton).toBe(true);
    expect(getPanelManifest("terminal").showCloseButton).toBe(true);
    expect(getPanelManifest("file").showCloseButton).toBe(true);
    expect(getPanelManifest("working_diff").showCloseButton).toBe(true);
  });

  it("allows many side chats and one tab per side agent", () => {
    expect(getPanelManifest("side_chat").singleton).toBe(false);
    expect(panelResourceKey({ kind: "side_chat", agentId: "side-1", workspaceId: "w" })).not.toBe(
      panelResourceKey({ kind: "side_chat", agentId: "side-2", workspaceId: "w" }),
    );
    expect(panelCanLaunchInPane("side_chat", ["side_chat"])).toBe(true);
  });

  it("hides a singleton launch only when it already exists in the destination pane", () => {
    expect(panelCanLaunchInPane("files", ["files"])).toBe(false);
    expect(panelCanLaunchInPane("changes_tree", ["changes_tree"])).toBe(false);
    expect(panelCanLaunchInPane("files", ["changes_tree"])).toBe(true);
    expect(panelCanLaunchInPane("files", [])).toBe(true);
    expect(panelCanLaunchInPane("terminal", ["terminal"])).toBe(true);
  });

  it("keeps durable resource identity separate from transient target input", () => {
    expect(
      panelResourceKey({ kind: "working_diff", focusPath: "src/a.ts", focusRequestId: 1 }),
    ).toBe(panelResourceKey({ kind: "working_diff", focusPath: "src/b.ts", focusRequestId: 2 }));
    expect(panelResourceKey({ kind: "file", path: "src/a.ts" })).not.toBe(
      panelResourceKey({ kind: "file", path: "src/b.ts" }),
    );
    expect(
      panelResourceKey({
        kind: "plugin",
        pluginId: "review",
        panelId: "decisions",
        context: "workspace",
        params: { decisionId: "D1" },
      }),
    ).toBe(
      panelResourceKey({
        kind: "plugin",
        pluginId: "review",
        panelId: "decisions",
        context: "workspace",
        params: { decisionId: "D2" },
      }),
    );
    expect(
      panelResourceKey({
        kind: "plugin",
        pluginId: "review",
        panelId: "pr",
        context: "workspace",
        params: { prNumber: 1, commentId: "a" },
        identityKey: "1",
      }),
    ).toBe(
      panelResourceKey({
        kind: "plugin",
        pluginId: "review",
        panelId: "pr",
        context: "workspace",
        params: { prNumber: 1, commentId: "b" },
        identityKey: "1",
      }),
    );
    expect(
      panelResourceKey({
        kind: "plugin",
        pluginId: "review",
        panelId: "pr",
        context: "workspace",
        params: { prNumber: 1 },
        identityKey: "1",
      }),
    ).not.toBe(
      panelResourceKey({
        kind: "plugin",
        pluginId: "review",
        panelId: "pr",
        context: "workspace",
        params: { prNumber: 2 },
        identityKey: "2",
      }),
    );
  });
});
