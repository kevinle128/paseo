import { useCallback, useMemo, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import Maximize2 from "lucide-react-native/icons/maximize-2";
import Plus from "lucide-react-native/icons/plus";
import { withUnistyles } from "react-native-unistyles";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  WorkspaceTabIcon,
  WorkspaceTabPresentationResolver,
  type WorkspaceTabPresentation,
} from "@/screens/workspace/workspace-tab-presentation";
import { deriveWorkspacePaneState } from "@/screens/workspace/workspace-pane-state";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import {
  collectAllTabs,
  findPaneById,
  selectExplorerSidebarPaneId,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import type { Theme } from "@/styles/theme";
import {
  openExplorerSidebarNewTab,
  openExplorerSidebarTab,
  type ExplorerSidebarCommand,
} from "@/workspace-tabs/explorer-sidebar";

const ThemedPlus = withUnistyles(Plus);
const ThemedMaximize = withUnistyles(Maximize2);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const extraMutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundExtraMuted });
const NEW_TAB_LEADING = <ThemedPlus size={14} uniProps={mutedColorMapping} />;
const OPEN_TAB_TRAILING = <ThemedMaximize size={12} uniProps={extraMutedColorMapping} />;

function OpenTabItem({
  presentation,
  tabId,
  command,
}: {
  presentation: WorkspaceTabPresentation;
  tabId: string;
  command: ExplorerSidebarCommand;
}): ReactElement {
  const leading = useMemo(
    () => <WorkspaceTabIcon presentation={presentation} backdrop="surface2" />,
    [presentation],
  );
  const handleSelect = useCallback(() => openExplorerSidebarTab(command, tabId), [command, tabId]);
  return (
    <DropdownMenuItem
      testID={`side-panel-open-tab-${tabId}`}
      leading={leading}
      trailing={OPEN_TAB_TRAILING}
      onSelect={handleSelect}
    >
      {presentation.label}
    </DropdownMenuItem>
  );
}

function OpenTabRow({
  tab,
  serverId,
  workspaceId,
  command,
}: {
  tab: WorkspaceTabDescriptor;
  serverId: string;
  workspaceId: string;
  command: ExplorerSidebarCommand;
}): ReactElement {
  const renderItem = useCallback(
    (presentation: WorkspaceTabPresentation) => (
      <OpenTabItem presentation={presentation} tabId={tab.tabId} command={command} />
    ),
    [command, tab.tabId],
  );
  return (
    <WorkspaceTabPresentationResolver tab={tab} serverId={serverId} workspaceId={workspaceId}>
      {renderItem}
    </WorkspaceTabPresentationResolver>
  );
}

/**
 * The menu the Side panel toggle shows while the panel is closed and has tabs: pick a tab to open
 * the panel on it, or start a New tab.
 */
export function SidePanelOpenTabsMenuContent({
  serverId,
  workspaceId,
  command,
}: {
  serverId: string;
  workspaceId: string;
  command: ExplorerSidebarCommand & { workspaceKey: string };
}): ReactElement {
  const { t } = useTranslation();
  const { workspaceKey } = command;
  const layout = useWorkspaceLayoutStore((state) => state.layoutByWorkspace[workspaceKey]);
  const paneId = useWorkspaceLayoutStore((state) =>
    layout ? selectExplorerSidebarPaneId(state, workspaceKey) : null,
  );
  const handleNewTab = useCallback(() => openExplorerSidebarNewTab(command), [command]);
  const tabs = useMemo(() => {
    if (!layout || !paneId) return [];
    return deriveWorkspacePaneState({
      pane: findPaneById(layout.root, paneId),
      tabs: collectAllTabs(layout.root),
    })
      .tabs.map((tab) => tab.descriptor)
      .filter((tab) => tab.kind !== "new_tab");
  }, [layout, paneId]);

  return (
    <DropdownMenuContent
      side="bottom"
      align="end"
      offset={4}
      minWidth={220}
      testID="side-panel-open-tabs-menu"
    >
      <DropdownMenuLabel>{t("workspace.tabs.explorerSidebar.openTabs")}</DropdownMenuLabel>
      {tabs.map((tab) => (
        <OpenTabRow
          key={tab.key}
          tab={tab}
          serverId={serverId}
          workspaceId={workspaceId}
          command={command}
        />
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuItem
        testID="side-panel-open-tabs-new-tab"
        leading={NEW_TAB_LEADING}
        onSelect={handleNewTab}
      >
        {t("workspace.tabs.actions.newTab")}
      </DropdownMenuItem>
    </DropdownMenuContent>
  );
}
