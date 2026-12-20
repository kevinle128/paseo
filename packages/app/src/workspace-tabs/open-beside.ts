import { revealWorkspaceTab } from "./navigation";
import {
  collectAllTabs,
  findPaneById,
  findPaneContainingTab,
  selectSheetTab,
  useWorkspaceLayoutStore,
  type WorkspaceTabPlacement,
} from "@/stores/workspace-layout-store";
import { panelSupportsHost } from "@/panels/panel-manifest";
import { getPanelInstanceAttributes } from "@/panels/panel-instance-attributes";
import { workspaceTabTargetsEqual } from "@/workspace-tabs/identity";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";

interface OpenWorkspaceTargetInput {
  workspaceKey: string | null;
  target: WorkspaceTabTarget;
  parentTabId?: string | null;
}

interface OpenWorkspacePreviewInput extends OpenWorkspaceTargetInput {
  serverId: string;
  workspaceId: string;
}

/** Every kind the Main panel cannot hold lives in the Side panel. */
function belongsInSidePanel(target: WorkspaceTabTarget): boolean {
  return !panelSupportsHost(target.kind, "main");
}

function canReplacePreview(input: {
  serverId: string;
  workspaceId: string;
  tabId: string;
  currentTarget: WorkspaceTabTarget;
  nextTarget: WorkspaceTabTarget;
}): boolean {
  if (input.nextTarget.kind === "working_diff") {
    return input.currentTarget.kind === "working_diff";
  }
  return (
    input.nextTarget.kind === "file" &&
    input.currentTarget.kind === "file" &&
    !getPanelInstanceAttributes({
      serverId: input.serverId,
      workspaceId: input.workspaceId,
      tabId: input.tabId,
    }).modified
  );
}

type PaneTab = ReturnType<typeof collectAllTabs>[number];

/**
 * The preview a new selection replaces: the active tab when it is a replaceable preview, else the
 * latest replaceable preview the same source tab opened. A file tree shares the Side panel with the
 * files it opens, so the tree is usually the active tab when the next file is chosen.
 */
function findReplaceablePreviewTab(args: {
  input: OpenWorkspacePreviewInput;
  activeTab: PaneTab | null;
  paneTabs: PaneTab[];
  parentTabIdByTabId: Record<string, string>;
}): PaneTab | null {
  const { input, activeTab, paneTabs, parentTabIdByTabId } = args;
  const replaceable = (tab: PaneTab) =>
    canReplacePreview({
      serverId: input.serverId,
      workspaceId: input.workspaceId,
      tabId: tab.tabId,
      currentTarget: tab.target,
      nextTarget: input.target,
    });
  if (activeTab && replaceable(activeTab)) return activeTab;
  if (!input.parentTabId) return null;
  const opened = paneTabs.filter(
    (tab) => parentTabIdByTabId[tab.tabId] === input.parentTabId && replaceable(tab),
  );
  return opened.at(-1) ?? null;
}

/**
 * Opens an implicit target where its kind belongs: tool kinds in the Side panel, which this
 * reveals, and agent kinds in the pane of the tab they were opened from. Compact layouts keep
 * their sheet policy, so they pass no pane.
 */
export function openWorkspaceTarget(input: OpenWorkspaceTargetInput): string | null {
  if (!input.workspaceKey) return null;
  const store = useWorkspaceLayoutStore.getState();
  const layout = store.layoutByWorkspace[input.workspaceKey];
  let placement: WorkspaceTabPlacement | undefined;
  if (belongsInSidePanel(input.target)) {
    const paneId =
      store.layoutMode === "compact" ? null : store.showExplorerSidebar(input.workspaceKey);
    placement = paneId ? { mode: "prefer", paneId } : undefined;
  } else if (layout && input.parentTabId) {
    // A target opened from a tab belongs in that tab's pane, whichever pane has focus.
    const parentPane = findPaneContainingTab(layout.root, input.parentTabId);
    placement = parentPane ? { mode: "prefer", paneId: parentPane.id } : undefined;
  }
  return revealWorkspaceTab(
    input.workspaceKey,
    store.openTab({
      workspaceKey: input.workspaceKey,
      target: input.target,
      intent: "reveal",
      placement,
      parentTabId: input.parentTabId ?? undefined,
    }),
  );
}

/** Opens a tree selection in the Side panel, reusing an unmodified preview tab there. */
export function openWorkspacePreview(input: OpenWorkspacePreviewInput): string | null {
  if (!input.workspaceKey) return null;
  const store = useWorkspaceLayoutStore.getState();
  const layout = store.layoutByWorkspace[input.workspaceKey];
  if (!layout) return null;
  const existing = collectAllTabs(layout.root).some((tab) =>
    workspaceTabTargetsEqual(tab.target, input.target),
  );
  // The sheet is already a single replaceable slot, so it needs no preview tab.
  if (
    existing ||
    selectSheetTab(store, { workspaceKey: input.workspaceKey, target: input.target }) !== null
  ) {
    return openWorkspaceTarget(input);
  }

  const destinationPaneId = store.showExplorerSidebar(input.workspaceKey);
  if (!destinationPaneId) return null;
  const nextLayout = useWorkspaceLayoutStore.getState().layoutByWorkspace[input.workspaceKey];
  const destinationPane = nextLayout ? findPaneById(nextLayout.root, destinationPaneId) : null;
  const paneTabs = nextLayout ? collectAllTabs(nextLayout.root) : [];
  const activeTab = paneTabs.find((tab) => tab.tabId === destinationPane?.focusedTabId) ?? null;
  const replaceableTab = findReplaceablePreviewTab({
    input,
    activeTab,
    paneTabs: paneTabs.filter((tab) => destinationPane?.tabIds.includes(tab.tabId)),
    parentTabIdByTabId: nextLayout?.parentTabIdByTabId ?? {},
  });
  if (replaceableTab) {
    return revealWorkspaceTab(
      input.workspaceKey,
      store.replaceTab(input.workspaceKey, replaceableTab.tabId, input.target),
    );
  }
  return revealWorkspaceTab(
    input.workspaceKey,
    store.openTab({
      workspaceKey: input.workspaceKey,
      target: input.target,
      intent: "reveal",
      placement: { mode: "pane", paneId: destinationPaneId },
      parentTabId: input.parentTabId ?? activeTab?.tabId ?? undefined,
    }),
  );
}
