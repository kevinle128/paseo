import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => undefined),
    removeItem: vi.fn(async () => undefined),
  },
}));

import { usePanelStore } from "@/stores/panel-store";
import { useTerminalFocusRequestStore } from "@/terminal/focus-request";
import {
  collectAllTabs,
  findPaneById,
  selectExplorerSidebarPaneId,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import {
  isExplorerSidebarOpen,
  openExplorerSidebarNewTab,
  openExplorerSidebarTab,
  openExplorerSidebarView,
  resolveExplorerSidebarPresentation,
  resolveExplorerSidebarToggle,
  resolveSidePanelTerminalKey,
  selectExplorerSidebarTabCount,
  toggleExplorerSidebar,
  toggleSidePanelTerminal,
} from "@/workspace-tabs/explorer-sidebar";

const WORKSPACE_KEY = "server-1:ws-main";

function isFilesTab(tab: { target: { kind: string } }): boolean {
  return tab.target.kind === "files";
}

beforeEach(() => {
  useWorkspaceLayoutStore.setState({
    layoutByWorkspace: {},
    explorerSidebarPaneIdByWorkspace: {},
    sidePaneIdByWorkspace: {},
    splitSizesByWorkspace: {},
  });
  usePanelStore.setState({
    mobilePanel: { target: "agent", revision: 0 },
  });
});

describe("Explorer sidebar", () => {
  it("selects the Explorer shell from the form factor", () => {
    expect(resolveExplorerSidebarPresentation({ isCompact: true })).toBe("overlay");
    expect(resolveExplorerSidebarPresentation({ isCompact: false })).toBe("dock");
  });

  it("uses the same Explorer pane inside the compact overlay", () => {
    openExplorerSidebarView({
      isCompact: true,
      workspaceKey: WORKSPACE_KEY,
      view: "changes",
    });

    expect(usePanelStore.getState().mobilePanel.target).toBe("file-explorer");
    const state = useWorkspaceLayoutStore.getState();
    const layout = state.layoutByWorkspace[WORKSPACE_KEY];
    const pane = findPaneById(layout.root, selectExplorerSidebarPaneId(state, WORKSPACE_KEY)!);
    expect(
      collectAllTabs(layout.root).find((tab) => tab.tabId === pane?.focusedTabId)?.target.kind,
    ).toBe("changes_tree");
  });

  it("creates a dedicated desktop Explorer containing only its requested tree", () => {
    openExplorerSidebarView({
      isCompact: false,
      workspaceKey: WORKSPACE_KEY,
      view: "files",
    });

    const state = useWorkspaceLayoutStore.getState();
    const layout = state.layoutByWorkspace[WORKSPACE_KEY];
    const paneId = selectExplorerSidebarPaneId(state, WORKSPACE_KEY);
    expect(paneId).not.toBeNull();
    expect(layout && collectAllTabs(layout.root).map((tab) => tab.target.kind)).toContain("files");
  });

  it("toggles the desktop Explorer independently of ordinary panes", () => {
    const input = {
      isCompact: false,
      workspaceKey: WORKSPACE_KEY,
    };
    openExplorerSidebarView({ ...input, view: "files" });
    toggleExplorerSidebar(input);
    expect(isExplorerSidebarOpen(input)).toBe(false);
    toggleExplorerSidebar(input);
    expect(isExplorerSidebarOpen(input)).toBe(true);
    const openedState = useWorkspaceLayoutStore.getState();
    const openedLayout = openedState.layoutByWorkspace[WORKSPACE_KEY];
    const explorerPaneId = selectExplorerSidebarPaneId(openedState, WORKSPACE_KEY);
    const explorerPane =
      openedLayout && explorerPaneId ? findPaneById(openedLayout.root, explorerPaneId) : null;
    const activeExplorerTarget =
      openedLayout && explorerPane
        ? collectAllTabs(openedLayout.root).find((tab) => tab.tabId === explorerPane.focusedTabId)
            ?.target.kind
        : null;
    expect(activeExplorerTarget).toBe("files");
  });

  it("toggles the compact Explorer without changing its selected view", () => {
    const input = {
      isCompact: true,
      workspaceKey: WORKSPACE_KEY,
    };

    toggleExplorerSidebar(input);

    expect(isExplorerSidebarOpen(input)).toBe(true);
  });

  describe("toggle", () => {
    const input = { isCompact: false, workspaceKey: WORKSPACE_KEY };

    function sidePanelTargets(): string[] {
      const state = useWorkspaceLayoutStore.getState();
      const layout = state.layoutByWorkspace[WORKSPACE_KEY]!;
      const pane = findPaneById(layout.root, selectExplorerSidebarPaneId(state, WORKSPACE_KEY)!)!;
      return collectAllTabs(layout.root)
        .filter((tab) => pane.tabIds.includes(tab.tabId))
        .map((tab) => tab.target.kind);
    }

    it("picks close, new tab or tab menu from the open state and the tab count", () => {
      expect(resolveExplorerSidebarToggle({ isOpen: true, tabCount: 3 })).toBe("close");
      expect(resolveExplorerSidebarToggle({ isOpen: true, tabCount: 0 })).toBe("close");
      expect(resolveExplorerSidebarToggle({ isOpen: false, tabCount: 0 })).toBe("open-new-tab");
      expect(resolveExplorerSidebarToggle({ isOpen: false, tabCount: 2 })).toBe("ask-which-tab");
    });

    it("opens a closed Side panel without tabs on a New tab launcher", () => {
      toggleExplorerSidebar(input);

      expect(isExplorerSidebarOpen(input)).toBe(true);
      expect(sidePanelTargets()).toEqual(["new_tab"]);
    });

    it("asks which tab to open instead of opening a closed Side panel that has tabs", () => {
      openExplorerSidebarView({ ...input, view: "files" });
      toggleExplorerSidebar(input);
      const askWhichTab = vi.fn();

      toggleExplorerSidebar({ ...input, onAskWhichTab: askWhichTab });

      expect(askWhichTab).toHaveBeenCalledTimes(1);
      expect(isExplorerSidebarOpen(input)).toBe(false);
    });

    it("closes an open Side panel", () => {
      openExplorerSidebarView({ ...input, view: "files" });
      const askWhichTab = vi.fn();

      toggleExplorerSidebar({ ...input, onAskWhichTab: askWhichTab });

      expect(isExplorerSidebarOpen(input)).toBe(false);
      expect(askWhichTab).not.toHaveBeenCalled();
    });

    it("does not count a New tab launcher as a tab", () => {
      toggleExplorerSidebar(input);
      toggleExplorerSidebar(input);
      const state = useWorkspaceLayoutStore.getState();

      expect(isExplorerSidebarOpen(input)).toBe(false);
      expect(selectExplorerSidebarTabCount(state, WORKSPACE_KEY)).toBe(0);
    });

    it("reuses the New tab launcher the Side panel already holds", () => {
      openExplorerSidebarNewTab(input);
      openExplorerSidebarNewTab(input);

      expect(sidePanelTargets()).toEqual(["new_tab"]);
    });

    it("opens the Side panel on a chosen tab", () => {
      openExplorerSidebarView({ ...input, view: "files" });
      openExplorerSidebarView({ ...input, view: "changes" });
      toggleExplorerSidebar(input);
      const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY]!;
      const filesTab = collectAllTabs(layout.root).find(isFilesTab)!;

      openExplorerSidebarTab(input, filesTab.tabId);

      expect(isExplorerSidebarOpen(input)).toBe(true);
      const state = useWorkspaceLayoutStore.getState();
      const pane = findPaneById(
        state.layoutByWorkspace[WORKSPACE_KEY]!.root,
        selectExplorerSidebarPaneId(state, WORKSPACE_KEY)!,
      );
      expect(pane?.focusedTabId).toBe(filesTab.tabId);
    });
  });
});

describe("Side panel terminal key", () => {
  const terminals = [
    { tabId: "t-old", terminalId: "term-old", createdAt: 10 },
    { tabId: "t-new", terminalId: "term-new", createdAt: 20 },
  ];

  it("closes the panel only while a terminal in it has keyboard focus", () => {
    expect(resolveSidePanelTerminalKey({ isOpen: true, terminalFocused: true, terminals })).toEqual(
      { kind: "hide" },
    );
    expect(
      resolveSidePanelTerminalKey({ isOpen: true, terminalFocused: false, terminals }),
    ).toMatchObject({ kind: "focus" });
    expect(
      resolveSidePanelTerminalKey({ isOpen: false, terminalFocused: true, terminals }),
    ).toMatchObject({ kind: "focus" });
  });

  it("creates a terminal when the panel holds none", () => {
    expect(
      resolveSidePanelTerminalKey({ isOpen: false, terminalFocused: false, terminals: [] }),
    ).toEqual({ kind: "create" });
  });

  it("focuses the most recently opened terminal", () => {
    expect(
      resolveSidePanelTerminalKey({ isOpen: false, terminalFocused: false, terminals }),
    ).toEqual({ kind: "focus", tabId: "t-new", terminalId: "term-new" });
  });

  describe("on the layout store", () => {
    const input = { isCompact: false, workspaceKey: WORKSPACE_KEY };

    it("opens the panel and asks for a terminal when it holds none", () => {
      const createTerminal = vi.fn();

      toggleSidePanelTerminal({ ...input, terminalFocused: false, createTerminal });

      expect(isExplorerSidebarOpen(input)).toBe(true);
      expect(createTerminal).toHaveBeenCalledWith(
        selectExplorerSidebarPaneId(useWorkspaceLayoutStore.getState(), WORKSPACE_KEY),
      );
    });

    it("reveals the latest terminal and requests its focus, then closes on a second press", () => {
      const store = useWorkspaceLayoutStore.getState();
      const paneId = store.ensureExplorerSidebar(WORKSPACE_KEY)!;
      store.openTab({
        workspaceKey: WORKSPACE_KEY,
        target: { kind: "terminal", terminalId: "term-a" },
        intent: "new",
        placement: { mode: "pane", paneId },
      });
      store.openTab({
        workspaceKey: WORKSPACE_KEY,
        target: { kind: "terminal", terminalId: "term-b" },
        intent: "new",
        placement: { mode: "pane", paneId },
      });
      store.hideExplorerSidebar(WORKSPACE_KEY);
      const createTerminal = vi.fn();

      toggleSidePanelTerminal({ ...input, terminalFocused: false, createTerminal });

      expect(isExplorerSidebarOpen(input)).toBe(true);
      expect(createTerminal).not.toHaveBeenCalled();
      const counts = useTerminalFocusRequestStore.getState().countByTerminalId;
      expect(counts["term-b"]).toBe(1);
      expect(counts["term-a"]).toBeUndefined();

      toggleSidePanelTerminal({ ...input, terminalFocused: true, createTerminal });

      expect(isExplorerSidebarOpen(input)).toBe(false);
    });
  });
});
