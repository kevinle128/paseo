import { supportsDesktopPaneSplits } from "@/constants/layout";
import { revealWorkspaceTab } from "./navigation";
import {
  collectAllTabs,
  createWorkspaceLayoutWithExplorerSidebar,
  findPaneContainingTab,
  resolveExplorerSidebarPaneId,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import {
  isExplorerSidebarOpen,
  openExplorerSidebarView,
  type ExplorerSidebarView,
} from "@/workspace-tabs/explorer-sidebar";
import { openWorkspaceTarget } from "@/workspace-tabs/open-beside";

interface WorkspaceViewInput {
  isCompact: boolean;
  workspaceKey: string | null;
  supportsPaneSplits?: boolean;
}

function supportingViewsBelongInExplorer(input: WorkspaceViewInput): boolean {
  return input.isCompact || !(input.supportsPaneSplits ?? supportsDesktopPaneSplits());
}

function openExplorerView(input: WorkspaceViewInput, view: ExplorerSidebarView): void {
  openExplorerSidebarView({ ...input, view });
}

/** Opens the workspace Changes view according to the current layout and diff preference. */
export function openWorkspaceChanges(input: WorkspaceViewInput): string | null {
  if (supportingViewsBelongInExplorer(input)) {
    openExplorerView(input, "changes");
    return null;
  }
  return openWorkspaceTarget({
    workspaceKey: input.workspaceKey,
    target: { kind: "working_diff" },
  });
}

/** Reveals Changes from the composer, then opens its diff on a subsequent desktop action. */
export function openComposerChanges(input: WorkspaceViewInput): string | null {
  if (supportingViewsBelongInExplorer(input) || isExplorerSidebarOpen(input)) {
    return openWorkspaceChanges(input);
  }
  openExplorerView(input, "changes");
  return null;
}

/** Opens the workspace pull request in the Side panel. */
export function openWorkspacePullRequest(input: WorkspaceViewInput): string | null {
  if (!input.workspaceKey) return null;
  const store = useWorkspaceLayoutStore.getState();
  const paneId = store.ensureExplorerSidebar(input.workspaceKey);
  const tabId = store.openTab({
    workspaceKey: input.workspaceKey,
    target: { kind: "pull_request" },
    intent: "reveal",
    placement: paneId ? { mode: "prefer", paneId } : undefined,
  });
  revealWorkspaceTab(input.workspaceKey, tabId);
  return tabId;
}

/** Opens a side chat in the Side panel and makes it the active tab. */
export function openWorkspaceSideChat(input: {
  workspaceKey: string | null;
  agentId: string;
  workspaceId: string;
}): string | null {
  if (!input.workspaceKey) return null;
  const store = useWorkspaceLayoutStore.getState();
  const paneId = store.ensureExplorerSidebar(input.workspaceKey);
  const tabId = store.openTab({
    workspaceKey: input.workspaceKey,
    target: { kind: "side_chat", agentId: input.agentId, workspaceId: input.workspaceId },
    intent: "reveal",
    placement: paneId ? { mode: "prefer", paneId } : undefined,
  });
  revealWorkspaceTab(input.workspaceKey, tabId);
  return tabId;
}

/** Adds a detected desktop PR once without revealing or selecting its destination. */
export function autoOpenWorkspacePullRequest(input: {
  workspaceKey: string | null;
}): string | null {
  if (!input.workspaceKey) return null;
  const workspaceKey = input.workspaceKey;
  const store = useWorkspaceLayoutStore.getState();
  return store.autoOpenPullRequestTab(workspaceKey, () => {
    const layout =
      store.layoutByWorkspace[workspaceKey] ?? createWorkspaceLayoutWithExplorerSidebar();
    // A background open finds an existing PR tab wherever the user left it.
    if (collectAllTabs(layout.root).some((tab) => tab.target.kind === "pull_request")) {
      return {};
    }
    const paneId = resolveExplorerSidebarPaneId(
      layout,
      store.explorerSidebarPaneIdByWorkspace[workspaceKey],
    );
    const changes = collectAllTabs(layout.root).find(
      (tab) =>
        tab.target.kind === "changes_tree" &&
        findPaneContainingTab(layout.root, tab.tabId)?.id === paneId,
    );
    return {
      placement: paneId ? { mode: "prefer", paneId } : undefined,
      insertionPosition: changes ? { afterTabId: changes.tabId } : undefined,
    };
  });
}
