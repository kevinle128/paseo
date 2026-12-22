import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-context";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { PaneFocusProvider, PaneProvider } from "@/panels/pane-context";
import { ensurePanelsRegistered } from "@/panels/register-panels";
import { pluginExecutionApprovals } from "@/plugins/execution-approval";
import { pluginRegistry } from "@/plugins/registry";
import { useSessionStore } from "@/stores/session-store";
import { NewTabLauncherProvider } from "@/workspace-tabs/launcher";
import type { SideChatParent } from "@/workspace-tabs/side-chat";
import { newTabPanelRegistration } from "./new-tab-panel";

vi.mock("expo-router", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

ensurePanelsRegistered();

const SERVER_ID = "new-tab-spacing-server";
const WORKSPACE_ID = "new-tab-spacing-workspace";
const TAB_ID = "tab-new";
const noop = () => undefined;

const fakeDaemon = {
  observeEvents: () => ({
    ready: Promise.resolve({ subscriptionId: "events" }),
    subscribe: () => () => undefined,
    release: async () => undefined,
  }),
} as unknown as DaemonClient;

const NewTabPanel = newTabPanelRegistration.component;

const PANE_FOCUS_VALUE = {
  isWorkspaceFocused: true,
  isPaneFocused: true,
  isInteractive: true,
  focusPane: noop,
};

const PANE_VALUE = {
  host: "explorer" as const,
  serverId: SERVER_ID,
  workspaceId: WORKSPACE_ID,
  tabId: TAB_ID,
  target: { kind: "new_tab" as const },
  openTab: noop,
  openPreferredTarget: noop,
  closeCurrentTab: noop,
  retargetCurrentTab: noop,
  setCurrentTabState: noop,
  openFileInWorkspace: noop,
  openImportSheet: noop,
};

const MAIN_PANE_VALUE = { ...PANE_VALUE, host: "main" as const };

const launch = vi.fn();
const openSideChat = vi.fn(async () => undefined);
const toast = { show: vi.fn(), copied: vi.fn(), error: vi.fn() } as unknown as ToastApi;

const LAUNCHER_VALUE = {
  showChanges: true,
  showPullRequest: false,
  showBrowser: true,
  terminalDisabled: false,
  sideChatParent: null as SideChatParent | null,
  openSideChat,
  launch,
};

const CODEX_PARENT: SideChatParent = {
  agentId: "agent-1",
  provider: "codex",
  workspaceId: WORKSPACE_ID,
};

function PanelUnderTest({
  paneValue,
  launcherValue,
}: {
  paneValue: typeof PANE_VALUE | typeof MAIN_PANE_VALUE;
  launcherValue: typeof LAUNCHER_VALUE;
}) {
  return (
    <PaneFocusProvider value={PANE_FOCUS_VALUE}>
      <PaneProvider value={paneValue}>
        <NewTabLauncherProvider value={launcherValue}>
          <NewTabPanel />
        </NewTabLauncherProvider>
      </PaneProvider>
    </PaneFocusProvider>
  );
}

describe("NewTabPanel launcher", () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal("React", React);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    host.style.width = "1024px";
    host.style.height = "800px";
    host.style.display = "flex";
    document.body.appendChild(host);
    root = createRoot(host);

    pluginExecutionApprovals.setDecision(SERVER_ID, "launcher-plugin", "approved");
    pluginRegistry.installCatalog(
      SERVER_ID,
      [
        {
          id: "launcher-plugin",
          requirements: { paseo: ">=0.8.0" },
          clientBundle: `(function() {
            const Component = () => null;
            return { default: function(client) {
              client.addWorkspacePanel({
                id: "decision",
                title: "Decision",
                icon: "Scale",
                locations: ["workspace", "explorer"],
                Component,
              });
              return function() {};
            }};
          })`,
        },
      ],
      { client: fakeDaemon, audio: { play: async () => 0 } },
    );
  });

  afterEach(() => {
    launch.mockClear();
    openSideChat.mockClear();
    vi.mocked(toast.show).mockClear();
    vi.mocked(toast.error).mockClear();
    useSessionStore.setState({ sessions: {} });
    act(() => root.unmount());
    host.remove();
    pluginRegistry.removeHost(SERVER_ID);
    pluginExecutionApprovals.clearHost(SERVER_ID);
    vi.unstubAllGlobals();
  });

  function renderPanel(
    paneValue: typeof PANE_VALUE | typeof MAIN_PANE_VALUE,
    launcherValue: typeof LAUNCHER_VALUE = LAUNCHER_VALUE,
  ) {
    const queryClient = new QueryClient();

    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <I18nextProvider i18n={i18n}>
            <ToastApiProvider api={toast}>
              <CoreRegistriesProvider>
                <PanelUnderTest paneValue={paneValue} launcherValue={launcherValue} />
              </CoreRegistriesProvider>
            </ToastApiProvider>
          </I18nextProvider>
        </QueryClientProvider>,
      );
    });

    return Array.from(host.querySelectorAll('[data-new-tab-launcher-row="true"]')).map((node) =>
      node.getAttribute("data-testid"),
    );
  }

  it("lists the Side panel tools in order, then plugin panels, with no agent and no terminal profiles", () => {
    const renderedRowIds = renderPanel(PANE_VALUE);

    expect(renderedRowIds).toEqual([
      "workspace-new-tab-terminal",
      "workspace-new-tab-changes",
      "workspace-new-tab-side-chat",
      "workspace-new-tab-files",
      "workspace-new-tab-browser",
      "workspace-new-tab-plugin:launcher-plugin:decision",
    ]);
    expect(host.textContent).not.toContain("Terminal profiles");
  });

  it("keeps keyboard focus in the search box instead of the first card", () => {
    renderPanel(PANE_VALUE);

    const search = host.querySelector('[data-testid="workspace-new-tab-search"]');
    expect(search).not.toBeNull();
    expect(document.activeElement).toBe(search);
  });

  it("offers only agents in the Main panel, without a search box", () => {
    const renderedRowIds = renderPanel(MAIN_PANE_VALUE);

    expect(renderedRowIds).toContain("workspace-new-tab-agent");
    expect(renderedRowIds).not.toContain("workspace-new-tab-terminal");
    expect(renderedRowIds).not.toContain("workspace-new-tab-browser");
    expect(host.querySelector('[data-testid="workspace-new-tab-search"]')).toBeNull();
  });

  it("hides the Browser card when the browser is not available", () => {
    const renderedRowIds = renderPanel(PANE_VALUE, { ...LAUNCHER_VALUE, showBrowser: false });

    expect(renderedRowIds).not.toContain("workspace-new-tab-browser");
  });

  it("asks for files only when the browser is not available", () => {
    const searchPlaceholder = () =>
      host.querySelector('[data-testid="workspace-new-tab-search"]')?.getAttribute("placeholder");

    renderPanel(PANE_VALUE);
    expect(searchPlaceholder()).toBe("Search files or enter a URL");

    renderPanel(PANE_VALUE, { ...LAUNCHER_VALUE, showBrowser: false });
    expect(searchPlaceholder()).toBe("Search files");
  });

  function sideChatCard() {
    return host.querySelector<HTMLElement>('[data-testid="workspace-new-tab-side-chat"]');
  }

  function hostSupportsSideChat(supported: boolean) {
    useSessionStore.setState({
      sessions: {
        [SERVER_ID]: {
          serverInfo: { features: { sideChat: supported, sideChatEphemeral: supported } },
        },
      } as never,
    });
  }

  it("disables Side chat with no selected agent and shows no toast on click", () => {
    hostSupportsSideChat(true);
    renderPanel(PANE_VALUE);

    expect(sideChatCard()?.textContent).toContain("Select an agent in the main panel");
    act(() => sideChatCard()?.click());

    expect(openSideChat).not.toHaveBeenCalled();
    expect(toast.show).not.toHaveBeenCalled();
  });

  it("disables Side chat for a provider that cannot enforce read-only", () => {
    hostSupportsSideChat(true);
    renderPanel(PANE_VALUE, {
      ...LAUNCHER_VALUE,
      sideChatParent: { ...CODEX_PARENT, provider: "opencode" },
    });

    expect(sideChatCard()?.textContent).toContain(
      "This provider does not support a read-only side chat yet.",
    );
    act(() => sideChatCard()?.click());
    expect(openSideChat).not.toHaveBeenCalled();
  });

  it("disables Side chat on a host that predates it", () => {
    hostSupportsSideChat(false);
    renderPanel(PANE_VALUE, { ...LAUNCHER_VALUE, sideChatParent: CODEX_PARENT });

    expect(sideChatCard()?.textContent).toContain("Update the host");
  });

  it("opens a side chat for the selected Codex agent", () => {
    hostSupportsSideChat(true);
    renderPanel(PANE_VALUE, { ...LAUNCHER_VALUE, sideChatParent: CODEX_PARENT });

    act(() => sideChatCard()?.click());

    expect(openSideChat).toHaveBeenCalledTimes(1);
    expect(launch).not.toHaveBeenCalled();
  });
});
