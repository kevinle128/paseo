import { selectIsCompactFileExplorerOpen, usePanelStore } from "@/stores/panel-store";
import {
  collectAllTabs,
  findPaneById,
  selectExplorerSidebarPaneId,
  selectIsExplorerSidebarVisible,
  useWorkspaceLayoutStore,
  type WorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import type { AppOverlays } from "@/workspace-tabs/navigation";

export type ExplorerSidebarView = "changes" | "files" | "pr";
export type ExplorerSidebarPresentation = "overlay" | "dock";

const VIEW_TARGETS: Record<ExplorerSidebarView, WorkspaceTabTarget> = {
  changes: { kind: "changes_tree" },
  files: { kind: "files" },
  pr: { kind: "pull_request" },
};

export interface ExplorerSidebarQuery {
  isCompact: boolean;
  workspaceKey: string | null;
}

export interface ExplorerSidebarCommand extends ExplorerSidebarQuery {
  /** A phone's Explorer is an app overlay. Defaults to `follow`. */
  overlays?: AppOverlays;
}

export function resolveExplorerSidebarPresentation(
  input: Pick<ExplorerSidebarQuery, "isCompact">,
): ExplorerSidebarPresentation {
  if (input.isCompact) {
    return "overlay";
  }
  return "dock";
}

/** Reveals the Explorer sidebar and selects one of its navigation trees. */
export function openExplorerSidebarView(
  input: ExplorerSidebarQuery & { view: ExplorerSidebarView },
): void {
  if (!input.workspaceKey) return;
  const store = useWorkspaceLayoutStore.getState();
  const paneId = showExplorerSidebar(input);
  store.openTab({
    workspaceKey: input.workspaceKey,
    target: VIEW_TARGETS[input.view],
    intent: "reveal",
    placement: paneId ? { mode: "pane", paneId } : undefined,
  });
}

export function showExplorerSidebar(input: ExplorerSidebarCommand): string | null {
  if (input.isCompact && input.overlays !== "keep") {
    usePanelStore.getState().showMobileFileExplorer();
  }
  if (input.workspaceKey) {
    const store = useWorkspaceLayoutStore.getState();
    return input.isCompact
      ? store.ensureExplorerSidebar(input.workspaceKey)
      : store.showExplorerSidebar(input.workspaceKey);
  }
  return null;
}

export function hideExplorerSidebar(input: ExplorerSidebarCommand): void {
  if (input.isCompact) {
    if (input.overlays !== "keep") usePanelStore.getState().showMobileAgent();
    return;
  }
  if (input.workspaceKey) {
    useWorkspaceLayoutStore.getState().hideExplorerSidebar(input.workspaceKey);
  }
}

export type ExplorerSidebarToggleOutcome = "close" | "open-new-tab" | "ask-which-tab";

/**
 * What toggling the Side panel does: close it when open; open it on a New tab launcher when it has
 * no tab to show; otherwise ask which tab to open.
 */
export function resolveExplorerSidebarToggle(input: {
  isOpen: boolean;
  tabCount: number;
}): ExplorerSidebarToggleOutcome {
  if (input.isOpen) return "close";
  return input.tabCount === 0 ? "open-new-tab" : "ask-which-tab";
}

/** The tabs a Side panel holds, not counting an empty New tab launcher. */
export function selectExplorerSidebarTabCount(
  state: Pick<WorkspaceLayoutStore, "layoutByWorkspace" | "explorerSidebarPaneIdByWorkspace">,
  workspaceKey: string,
): number {
  const layout = state.layoutByWorkspace[workspaceKey];
  const paneId = layout ? selectExplorerSidebarPaneId(state, workspaceKey) : null;
  const pane = layout && paneId ? findPaneById(layout.root, paneId) : null;
  if (!layout || !pane) return 0;
  const ownTabIds = new Set(pane.tabIds);
  return collectAllTabs(layout.root).filter(
    (tab) => ownTabIds.has(tab.tabId) && tab.target.kind !== "new_tab",
  ).length;
}

export function useExplorerSidebarTabCount(workspaceKey: string | null): number {
  return useWorkspaceLayoutStore((state) =>
    workspaceKey ? selectExplorerSidebarTabCount(state, workspaceKey) : 0,
  );
}

/** Shows the Side panel on a New tab launcher, reusing the one it already holds. */
export function openExplorerSidebarNewTab(input: ExplorerSidebarCommand): void {
  const paneId = showExplorerSidebar(input);
  if (!paneId || !input.workspaceKey) return;
  const store = useWorkspaceLayoutStore.getState();
  const layout = store.layoutByWorkspace[input.workspaceKey];
  const pane = layout ? findPaneById(layout.root, paneId) : null;
  const existing = layout
    ? collectAllTabs(layout.root).find(
        (tab) => pane?.tabIds.includes(tab.tabId) && tab.target.kind === "new_tab",
      )
    : null;
  if (existing) {
    store.focusTab(input.workspaceKey, existing.tabId);
    return;
  }
  store.openTab({
    workspaceKey: input.workspaceKey,
    target: { kind: "new_tab" },
    intent: "new",
    placement: { mode: "pane", paneId },
  });
}

/** Shows the Side panel on one of its tabs and focuses it. */
export function openExplorerSidebarTab(input: ExplorerSidebarCommand, tabId: string): void {
  if (!input.workspaceKey) return;
  showExplorerSidebar(input);
  useWorkspaceLayoutStore.getState().focusTab(input.workspaceKey, tabId);
}

export function toggleExplorerSidebar(
  input: ExplorerSidebarCommand & {
    /** Called when the user has tabs to choose from. Without it the panel just opens. */
    onAskWhichTab?: () => void;
  },
): void {
  const outcome = resolveExplorerSidebarToggle({
    isOpen: isExplorerSidebarOpen(input),
    tabCount: input.workspaceKey
      ? selectExplorerSidebarTabCount(useWorkspaceLayoutStore.getState(), input.workspaceKey)
      : 0,
  });
  if (outcome === "close") {
    hideExplorerSidebar(input);
  } else if (outcome === "open-new-tab") {
    openExplorerSidebarNewTab(input);
  } else if (input.onAskWhichTab) {
    input.onAskWhichTab();
  } else {
    showExplorerSidebar(input);
  }
}

export function useIsExplorerSidebarOpen(input: ExplorerSidebarQuery): boolean {
  const compactOpen = usePanelStore(selectIsCompactFileExplorerOpen);
  const paneOpen = useWorkspaceLayoutStore((state) =>
    input.workspaceKey ? selectIsExplorerSidebarVisible(state, input.workspaceKey) : false,
  );
  return input.isCompact ? compactOpen : paneOpen;
}

export function isExplorerSidebarOpen(input: ExplorerSidebarQuery): boolean {
  if (input.isCompact) {
    return selectIsCompactFileExplorerOpen(usePanelStore.getState());
  }
  return Boolean(
    input.workspaceKey &&
    selectIsExplorerSidebarVisible(useWorkspaceLayoutStore.getState(), input.workspaceKey),
  );
}
