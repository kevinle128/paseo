import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

import { setPanelInstanceAttributes } from "@/panels/panel-instance-attributes";
import {
  collectAllPanes,
  collectAllTabs,
  findPaneById,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import { openWorkspacePreview, openWorkspaceTarget } from "@/workspace-tabs/open-beside";

const WORKSPACE_KEY = "server-1:workspace-1";

beforeEach(() => {
  useWorkspaceLayoutStore.setState({
    layoutMode: "split-panes",
    sheetsByWorkspace: {},
    layoutByWorkspace: {},
    explorerSidebarPaneIdByWorkspace: {},
    sidePaneIdByWorkspace: {},
  });
});

describe("openWorkspacePreview", () => {
  it("opens a compact file preview in the sheet instead of replacing the active file tab", () => {
    const store = useWorkspaceLayoutStore.getState();
    const fileTabId = store.openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "file", path: "src/open.ts" },
      intent: "reveal",
    });
    store.setLayoutMode("compact");

    const tabId = openWorkspacePreview({
      workspaceKey: WORKSPACE_KEY,
      serverId: "server-1",
      workspaceId: "workspace-1",
      target: { kind: "file", path: "src/preview.ts" },
    });

    const state = useWorkspaceLayoutStore.getState();
    expect(state.sheetsByWorkspace[WORKSPACE_KEY]?.at(-1)?.tab).toMatchObject({
      tabId,
      target: { kind: "file", path: "src/preview.ts" },
    });
    const root = state.layoutByWorkspace[WORKSPACE_KEY].root;
    expect(findPaneById(root, "explorer")?.tabIds).toEqual([fileTabId]);
    expect(collectAllTabs(root).find((tab) => tab.tabId === fileTabId)?.target).toEqual({
      kind: "file",
      path: "src/open.ts",
    });
  });
});

describe("replacing a preview from a file tree in the Side panel", () => {
  const preview = (path: string, parentTabId: string | null) =>
    openWorkspacePreview({
      workspaceKey: WORKSPACE_KEY,
      serverId: "server-1",
      workspaceId: "workspace-1",
      target: { kind: "file", path },
      parentTabId,
    });

  it("replaces the previous preview the same tree opened even while the tree is active", () => {
    const store = useWorkspaceLayoutStore.getState();
    const filesTabId = store.openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "files" },
      intent: "reveal",
    });
    const first = preview("src/a.ts", filesTabId);
    // Choosing the next file means selecting the tree again, so the tree is the active tab.
    store.focusTab(WORKSPACE_KEY, filesTabId ?? "");
    const second = preview("src/b.ts", filesTabId);

    const root = useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY].root;
    const targets = collectAllTabs(root).map((tab) => tab.target);
    expect(second).toBe(first);
    expect(targets).toContainEqual({ kind: "file", path: "src/b.ts" });
    expect(targets).not.toContainEqual({ kind: "file", path: "src/a.ts" });
  });

  it("keeps a preview that has unsaved work and opens the next file as a new tab", () => {
    const store = useWorkspaceLayoutStore.getState();
    const filesTabId = store.openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "files" },
      intent: "reveal",
    });
    const first = preview("src/a.ts", filesTabId);
    setPanelInstanceAttributes(
      { serverId: "server-1", workspaceId: "workspace-1", tabId: first ?? "" },
      { modified: true },
    );
    try {
      const second = preview("src/b.ts", filesTabId);
      expect(second).not.toBe(first);
    } finally {
      setPanelInstanceAttributes(
        { serverId: "server-1", workspaceId: "workspace-1", tabId: first ?? "" },
        { modified: false },
      );
    }
  });
});

describe("previews under a sheet with unsaved work", () => {
  const sheetTarget = { kind: "file" as const, path: "src/draft.ts" };
  let sheetTabId: string | null = null;

  afterEach(() => {
    if (sheetTabId) {
      setPanelInstanceAttributes(
        { serverId: "server-1", workspaceId: "workspace-1", tabId: sheetTabId },
        { modified: false },
      );
    }
    sheetTabId = null;
  });

  function previewFile(path: string): string | null {
    return openWorkspacePreview({
      workspaceKey: WORKSPACE_KEY,
      serverId: "server-1",
      workspaceId: "workspace-1",
      target: { kind: "file", path },
    });
  }

  it("stacks link previews over the sheet instead of dropping its unsaved work", () => {
    const store = useWorkspaceLayoutStore.getState();
    store.openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "terminal", terminalId: "term-1" },
      intent: "reveal",
    });
    store.setLayoutMode("compact");
    sheetTabId = store.openTab({
      workspaceKey: WORKSPACE_KEY,
      target: sheetTarget,
      intent: "reveal",
    });
    setPanelInstanceAttributes(
      { serverId: "server-1", workspaceId: "workspace-1", tabId: sheetTabId ?? "" },
      { modified: true },
    );

    previewFile("src/first.ts");
    previewFile("src/second.ts");

    const state = useWorkspaceLayoutStore.getState();
    expect(state.sheetsByWorkspace[WORKSPACE_KEY]?.map((sheet) => sheet.tab.target)).toEqual([
      sheetTarget,
      { kind: "file", path: "src/first.ts" },
      { kind: "file", path: "src/second.ts" },
    ]);
    const root = state.layoutByWorkspace[WORKSPACE_KEY].root;
    expect(findPaneById(root, "explorer")?.tabIds).toHaveLength(1);
  });
});

describe("opening a target", () => {
  function paneIdHolding(tabId: string | null): string | undefined {
    const root = useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY].root;
    return collectAllPanes(root).find((pane) => pane.tabIds.includes(tabId ?? ""))?.id;
  }

  it.each(["split-panes", "single-pane"] as const)(
    "puts a tool kind in the revealed Side panel in %s layouts",
    (layoutMode) => {
      useWorkspaceLayoutStore.getState().setLayoutMode(layoutMode);

      const tabId = openWorkspaceTarget({
        workspaceKey: WORKSPACE_KEY,
        target: { kind: "file", path: "src/open.ts" },
      });

      expect(paneIdHolding(tabId)).toBe("explorer");
      expect(
        findPaneById(
          useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY].root,
          "explorer",
        )?.hidden,
      ).not.toBe(true);
    },
  );

  it("opens a subagent in the pane of the agent it came from", () => {
    const store = useWorkspaceLayoutStore.getState();
    const parentTabId = store.openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "agent", agentId: "parent" },
      intent: "reveal",
    });
    const splitPaneId = store.splitPaneEmpty(WORKSPACE_KEY, {
      targetPaneId: "main",
      position: "right",
    });
    expect(splitPaneId).toEqual(expect.any(String));

    const tabId = openWorkspaceTarget({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "provider_subagent", parentAgentId: "parent", subagentId: "child" },
      parentTabId,
    });

    expect(paneIdHolding(tabId)).toBe(paneIdHolding(parentTabId));
  });
});
