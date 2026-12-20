import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  type ComponentType,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import Globe from "lucide-react-native/icons/globe";
import MessageSquare from "lucide-react-native/icons/message-square";
import SquarePen from "lucide-react-native/icons/square-pen";
import SquareTerminal from "lucide-react-native/icons/square-terminal";
import invariant from "tiny-invariant";
import { useToast } from "@/contexts/toast-context";
import { useSessionStore } from "@/stores/session-store";
import {
  getSideChatBlock,
  sideChatBlockMessage,
  type SideChatParent,
} from "@/workspace-tabs/side-chat";
import { pluginIconComponent } from "@/plugins/icons";
import { useInstalledPlugins } from "@/plugins/registry";
import type { InstalledPlugin } from "@/plugins/types";
import { pluginPanelSupportsLocation } from "@/plugins/workspace-panels/locations";
import { resolveParameterlessPluginPanelTarget } from "@/plugins/workspace-panels/resolution";
import type { NewTabSelection } from "@/workspace-tabs/new-tab";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import { panelSupportsHost, type PaneHost } from "@/panels/panel-manifest";
import {
  getPanelRegistration,
  type PanelIconProps,
  type PanelPresentation,
} from "@/panels/panel-registry";
import { getBuiltInLaunchOrder, type BuiltInLaunchItemId } from "./internal/catalog";

export type WorkspaceTabLaunchPurpose = "primary" | "supporting";

export type WorkspaceTabLaunchDestination =
  | { kind: "open"; paneId?: string }
  | { kind: "replace"; tabId: string };

export interface NewTabLauncher {
  showChanges: boolean;
  showPullRequest: boolean;
  showBrowser: boolean;
  terminalDisabled: boolean;
  /** The agent selected in the focused Main pane, or null when none is. */
  sideChatParent: SideChatParent | null;
  /** Opens a side chat for `sideChatParent`; rejects with a message to show when it cannot. */
  openSideChat: () => Promise<void>;
  launch: (selection: NewTabSelection, destination: WorkspaceTabLaunchDestination) => void;
}

export interface WorkspaceTabLaunchItem {
  id: string;
  label: string;
  Icon?: ComponentType<PanelIconProps>;
  /** A second line under the label, for an item that is announced but not ready. */
  caption?: string;
  disabled: boolean;
  /** The action whose key binding the card shows, when it has one. */
  shortcutActionId?: string;
  /** The panel this item opens, or null when it opens none. */
  panelKind: WorkspaceTabTarget["kind"] | null;
  launch: (destination: WorkspaceTabLaunchDestination) => void;
}

const NewTabLauncherContext = createContext<NewTabLauncher | null>(null);

export function NewTabLauncherProvider({
  value,
  children,
}: {
  value: NewTabLauncher;
  children: ReactNode;
}) {
  return <NewTabLauncherContext.Provider value={value}>{children}</NewTabLauncherContext.Provider>;
}

const BUILT_IN_SELECTIONS = {
  agent: { kind: "agent" },
  terminal: { kind: "terminal" },
  changes: { kind: "target", target: { kind: "changes_tree" } },
  files: { kind: "target", target: { kind: "files" } },
  browser: { kind: "browser" },
  pullRequest: { kind: "target", target: { kind: "pull_request" } },
} satisfies Record<Exclude<BuiltInLaunchItemId, "sideChat">, NewTabSelection>;

export function useNewTabLauncher(): NewTabLauncher {
  const launcher = useContext(NewTabLauncherContext);
  invariant(launcher, "NewTabLauncherProvider is required");
  return launcher;
}

function getLaunchPresentation(kind: WorkspaceTabTarget["kind"]): PanelPresentation {
  const registration = getPanelRegistration(kind);
  invariant(registration?.presentation, `Panel ${kind} has no launch presentation`);
  return registration.presentation;
}

export function useWorkspaceTabLaunchCatalog(input: {
  serverId: string;
  purpose: WorkspaceTabLaunchPurpose;
  host: PaneHost;
}): readonly WorkspaceTabLaunchItem[] {
  const { serverId, purpose, host } = input;
  const { t } = useTranslation();
  const toast = useToast();
  const launcher = useNewTabLauncher();
  const plugins = useInstalledPlugins();

  const launchSelection = useCallback(
    (selection: NewTabSelection) => (destination: WorkspaceTabLaunchDestination) => {
      launcher.launch(selection, destination);
    },
    [launcher],
  );
  const serverInfo = useSessionStore((state) => state.sessions[serverId]?.serverInfo ?? null);
  const sideChatBlock = getSideChatBlock({ parent: launcher.sideChatParent, serverInfo });
  const { openSideChat } = launcher;
  const startSideChat = useCallback(() => {
    void openSideChat().catch((error: unknown) => {
      toast.error(error instanceof Error ? error.message : String(error));
    });
  }, [openSideChat, toast]);

  return useMemo(() => {
    const changesPresentation = getLaunchPresentation("changes_tree");
    const filesPresentation = getLaunchPresentation("files");
    const pullRequestPresentation = getLaunchPresentation("pull_request");
    const builtIns: Record<BuiltInLaunchItemId, WorkspaceTabLaunchItem & { hidden?: boolean }> = {
      agent: {
        id: "agent",
        shortcutActionId: "paseo/workspace.tab.target.agent",
        label: t("workspace.tabs.fallback.agent"),
        Icon: SquarePen,
        disabled: false,
        panelKind: "draft",
        launch: launchSelection(BUILT_IN_SELECTIONS.agent),
      },
      terminal: {
        id: "terminal",
        shortcutActionId: "paseo/workspace.terminal.new",
        label: t("workspace.tabs.fallback.terminal"),
        Icon: SquareTerminal,
        disabled: launcher.terminalDisabled,
        panelKind: "terminal",
        launch: launchSelection(BUILT_IN_SELECTIONS.terminal),
      },
      changes: {
        id: "changes",
        shortcutActionId: "paseo/workspace.tab.target.changes",
        label: changesPresentation.label(t),
        Icon: changesPresentation.icon,
        disabled: false,
        panelKind: "changes_tree",
        hidden: !launcher.showChanges,
        launch: launchSelection(BUILT_IN_SELECTIONS.changes),
      },
      sideChat: {
        id: "side-chat",
        label: t("workspace.tabs.launcher.sideChat"),
        caption: sideChatBlock ? sideChatBlockMessage(sideChatBlock) : undefined,
        Icon: MessageSquare,
        disabled: sideChatBlock !== null,
        panelKind: null,
        launch: startSideChat,
      },
      files: {
        id: "files",
        shortcutActionId: "paseo/workspace.tab.target.files",
        label: filesPresentation.label(t),
        Icon: filesPresentation.icon,
        disabled: false,
        panelKind: "files",
        launch: launchSelection(BUILT_IN_SELECTIONS.files),
      },
      browser: {
        id: "browser",
        shortcutActionId: "paseo/workspace.tab.target.browser",
        label: t("workspace.tabs.fallback.browser"),
        Icon: Globe,
        disabled: false,
        panelKind: "browser",
        hidden: !launcher.showBrowser,
        launch: launchSelection(BUILT_IN_SELECTIONS.browser),
      },
      pullRequest: {
        id: "pull-request",
        label: pullRequestPresentation.label(t),
        Icon: pullRequestPresentation.icon,
        disabled: false,
        panelKind: "pull_request",
        hidden: !launcher.showPullRequest,
        launch: launchSelection(BUILT_IN_SELECTIONS.pullRequest),
      },
    };
    const builtInItems = getBuiltInLaunchOrder(purpose).flatMap((id) => {
      const item = builtIns[id];
      const supported = item.panelKind === null || panelSupportsHost(item.panelKind, host);
      return item.hidden || !supported ? [] : [item];
    });

    return [
      ...builtInItems,
      ...buildPluginWorkspaceTabLaunchItems({ plugins, serverId, host, launchSelection }),
    ];
  }, [
    host,
    launchSelection,
    launcher,
    plugins,
    purpose,
    serverId,
    sideChatBlock,
    startSideChat,
    t,
  ]);
}

/**
 * Builds launcher items for parameterless workspace panels registered on `serverId`,
 * skipping panels whose `params` schema rejects `{}` and isolating any throwing panel.
 */
export function buildPluginWorkspaceTabLaunchItems(input: {
  plugins: readonly InstalledPlugin[];
  serverId: string;
  host: PaneHost;
  launchSelection: (
    selection: NewTabSelection,
  ) => (destination: WorkspaceTabLaunchDestination) => void;
}): WorkspaceTabLaunchItem[] {
  const location = input.host === "explorer" ? "explorer" : "workspace";
  const pluginItems: WorkspaceTabLaunchItem[] = [];
  for (const plugin of input.plugins) {
    if (plugin.serverId !== input.serverId) continue;
    for (const panel of plugin.workspacePanels) {
      if (!pluginPanelSupportsLocation(panel, location)) continue;
      try {
        const target = resolveParameterlessPluginPanelTarget(plugin.id, panel);
        if (!target) continue;
        const selection: NewTabSelection = {
          kind: "target",
          target,
        };
        pluginItems.push({
          id: `plugin:${plugin.id}:${panel.id}`,
          label: plugin.i18n.resolve(panel.title, plugin.locale),
          Icon: pluginIconComponent(panel.icon),
          disabled: false,
          panelKind: "plugin",
          launch: input.launchSelection(selection),
        });
      } catch (error) {
        console.warn(
          `[WorkspaceTabLauncher] Skipping plugin panel "${plugin.id}/${panel.id}" launcher item:`,
          error,
        );
      }
    }
  }
  return pluginItems;
}

export { getBuiltInLaunchOrder } from "./internal/catalog";
