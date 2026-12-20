import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

import { usePanelStore } from "@/stores/panel-store";
import {
  collectAllTabs,
  findPaneById,
  selectExplorerSidebarPaneId,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import {
  autoOpenWorkspacePullRequest,
  openComposerChanges,
  openWorkspaceChanges,
  openWorkspacePullRequest,
  openWorkspaceSideChat,
} from "@/workspace-tabs/open-supporting-view";

const WORKSPACE_KEY = "server-1:workspace-1";

/** The Side panel starts empty; saved layouts may still hold Files and Changes. */
function seedFilesAndChanges() {
  const store = useWorkspaceLayoutStore.getState();
  for (const target of [{ kind: "files" }, { kind: "changes_tree" }] as const) {
    store.openTab({
      workspaceKey: WORKSPACE_KEY,
      target,
      intent: "background",
      placement: { mode: "prefer", paneId: "explorer" },
    });
  }
}

function activeExplorerKind() {
  const state = useWorkspaceLayoutStore.getState();
  const layout = state.layoutByWorkspace[WORKSPACE_KEY];
  const paneId = selectExplorerSidebarPaneId(state, WORKSPACE_KEY);
  const pane = paneId ? findPaneById(layout.root, paneId) : null;
  return collectAllTabs(layout.root).find((tab) => tab.tabId === pane?.focusedTabId)?.target.kind;
}

beforeEach(() => {
  usePanelStore.setState({
    mobilePanel: { target: "agent", revision: 0 },
  });
  useWorkspaceLayoutStore.setState({
    layoutMode: "split-panes",
    sheetsByWorkspace: {},
    pullRequestTabAutoOpenedByWorkspace: {},
    layoutByWorkspace: {},
    explorerSidebarPaneIdByWorkspace: {},
    sidePaneIdByWorkspace: {},
    splitSizesByWorkspace: {},
  });
});

describe("openWorkspaceChanges", () => {
  it("opens Changes in the compact Explorer", () => {
    useWorkspaceLayoutStore.getState().setLayoutMode("compact");
    openWorkspaceChanges({
      isCompact: true,
      workspaceKey: WORKSPACE_KEY,
    });

    expect(usePanelStore.getState().mobilePanel.target).toBe("file-explorer");
    expect(activeExplorerKind()).toBe("changes_tree");
  });
});

describe("openComposerChanges", () => {
  const input = {
    isCompact: false,
    supportsPaneSplits: true,
    workspaceKey: WORKSPACE_KEY,
  };

  it("opens the desktop Explorer on Changes when it is closed", () => {
    openComposerChanges(input);

    const state = useWorkspaceLayoutStore.getState();
    const explorerPaneId = state.explorerSidebarPaneIdByWorkspace[WORKSPACE_KEY];
    const layout = state.layoutByWorkspace[WORKSPACE_KEY];
    const explorerPane =
      layout && explorerPaneId ? findPaneById(layout.root, explorerPaneId) : null;
    const explorerTabKinds = layout
      ? collectAllTabs(layout.root)
          .filter((tab) => explorerPane?.tabIds.includes(tab.tabId))
          .map((tab) => tab.target.kind)
      : [];

    expect(explorerPane?.hidden).not.toBe(true);
    expect(explorerTabKinds).toContain("changes_tree");
    expect(layout && collectAllTabs(layout.root).map((tab) => tab.target.kind)).not.toContain(
      "working_diff",
    );
  });

  it("opens the diff in the Side panel when it is already open", () => {
    openComposerChanges(input);
    openComposerChanges(input);

    const state = useWorkspaceLayoutStore.getState();
    const layout = state.layoutByWorkspace[WORKSPACE_KEY];
    const explorerPane = findPaneById(layout.root, "explorer");
    const explorerTabKinds = collectAllTabs(layout.root)
      .filter((tab) => explorerPane?.tabIds.includes(tab.tabId))
      .map((tab) => tab.target.kind);

    expect(explorerTabKinds).toContain("working_diff");
    expect(explorerPane?.hidden).not.toBe(true);
  });

  it("keeps opening the compact Explorer on Changes", () => {
    useWorkspaceLayoutStore.getState().setLayoutMode("compact");
    openComposerChanges({ ...input, isCompact: true });
    openComposerChanges({ ...input, isCompact: true });

    expect(usePanelStore.getState().mobilePanel.target).toBe("file-explorer");
    expect(activeExplorerKind()).toBe("changes_tree");
  });
});

describe("openWorkspacePullRequest", () => {
  const input = {
    isCompact: false,
    supportsPaneSplits: true,
    workspaceKey: WORKSPACE_KEY,
  };

  it("opens the compact PR view in Explorer", () => {
    useWorkspaceLayoutStore.getState().setLayoutMode("compact");
    openWorkspacePullRequest({ ...input, isCompact: true });

    expect(usePanelStore.getState().mobilePanel.target).toBe("file-explorer");
    expect(activeExplorerKind()).toBe("pull_request");
  });

  it("opens PRs in the Side panel", () => {
    openWorkspacePullRequest(input);

    const state = useWorkspaceLayoutStore.getState();
    const layout = state.layoutByWorkspace[WORKSPACE_KEY];
    const explorerPane = findPaneById(layout.root, "explorer");
    const pullRequestTab = collectAllTabs(layout.root).find(
      (tab) => tab.target.kind === "pull_request",
    );

    expect(explorerPane?.tabIds).toContain(pullRequestTab?.tabId);
    expect(explorerPane?.hidden).not.toBe(true);
  });
});

describe("autoOpenWorkspacePullRequest", () => {
  it("silently adds the PR after Changes once, and never restores it after closing", () => {
    const store = useWorkspaceLayoutStore.getState();
    store.openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "agent", agentId: "agent-1" },
      intent: "reveal",
    });
    seedFilesAndChanges();
    store.openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "terminal", terminalId: "terminal-1" },
      intent: "background",
      placement: { mode: "prefer", paneId: "explorer" },
    });
    const before = useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY];
    const input = { workspaceKey: WORKSPACE_KEY };
    autoOpenWorkspacePullRequest(input);
    const after = useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY];
    const explorer = findPaneById(after.root, "explorer")!;
    expect(explorer.tabIds).toEqual([
      "files",
      "changes_tree",
      "pull_request",
      "terminal_terminal-1",
    ]);
    expect(explorer.hidden).toBe(true);
    expect(explorer.focusedTabId).toBe(findPaneById(before.root, "explorer")!.focusedTabId);
    expect(after.focusedPaneId).toBe(before.focusedPaneId);
    store.closeTab(WORKSPACE_KEY, "pull_request");
    autoOpenWorkspacePullRequest(input);
    expect(
      collectAllTabs(useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY].root).map(
        (tab) => tab.target.kind,
      ),
    ).not.toContain("pull_request");
  });
});

describe("automatic PR placement", () => {
  it("preserves reordering before and after detection", () => {
    const store = useWorkspaceLayoutStore.getState();
    seedFilesAndChanges();
    store.openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "pull_request" },
      intent: "background",
      placement: { mode: "prefer", paneId: "explorer" },
    });
    store.reorderTabsInPane(WORKSPACE_KEY, "explorer", ["pull_request", "files", "changes_tree"]);
    const before = useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY];
    autoOpenWorkspacePullRequest({ workspaceKey: WORKSPACE_KEY });
    expect(useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY]).toEqual(before);
  });

  it("appends in Explorer when Changes was closed", () => {
    const store = useWorkspaceLayoutStore.getState();
    store.openTab({
      workspaceKey: WORKSPACE_KEY,
      target: { kind: "agent", agentId: "agent-1" },
      intent: "reveal",
    });
    seedFilesAndChanges();
    store.closeTab(WORKSPACE_KEY, "changes_tree");
    autoOpenWorkspacePullRequest({ workspaceKey: WORKSPACE_KEY });
    expect(
      findPaneById(
        useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY].root,
        "explorer",
      )!.tabIds,
    ).toEqual(["files", "pull_request"]);
  });
});

describe("openWorkspaceSideChat", () => {
  it("opens each side chat as its own tab in the Side panel and makes the new one active", () => {
    seedFilesAndChanges();

    const first = openWorkspaceSideChat({
      workspaceKey: WORKSPACE_KEY,
      agentId: "side-1",
      workspaceId: "workspace-1",
    });
    const second = openWorkspaceSideChat({
      workspaceKey: WORKSPACE_KEY,
      agentId: "side-2",
      workspaceId: "workspace-1",
    });

    expect(first).not.toBe(second);
    const state = useWorkspaceLayoutStore.getState();
    const layout = state.layoutByWorkspace[WORKSPACE_KEY];
    const paneId = selectExplorerSidebarPaneId(state, WORKSPACE_KEY);
    const pane = paneId ? findPaneById(layout.root, paneId) : null;
    expect(pane?.tabIds).toEqual(expect.arrayContaining([first, second]));
    expect(pane?.focusedTabId).toBe(second);
    expect(activeExplorerKind()).toBe("side_chat");
  });

  it("does nothing without a workspace", () => {
    expect(
      openWorkspaceSideChat({ workspaceKey: null, agentId: "side-1", workspaceId: "w" }),
    ).toBeNull();
  });
});
