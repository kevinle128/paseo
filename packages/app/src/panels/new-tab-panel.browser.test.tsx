import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { PaneFocusProvider, PaneProvider } from "@/panels/pane-context";
import { ensurePanelsRegistered } from "@/panels/register-panels";
import { pluginExecutionApprovals } from "@/plugins/execution-approval";
import { pluginRegistry } from "@/plugins/registry";
import { NewTabLauncherProvider } from "@/workspace-tabs/launcher";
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

const LAUNCHER_VALUE = {
  showChanges: true,
  showPullRequest: false,
  showBrowser: true,
  terminalDisabled: false,
  launch: noop,
};

describe("NewTabPanel spacing and plugin panel grouping", () => {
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
    act(() => root.unmount());
    host.remove();
    pluginRegistry.removeHost(SERVER_ID);
    pluginExecutionApprovals.clearHost(SERVER_ID);
    vi.unstubAllGlobals();
  });

  function renderPanel(paneValue: typeof PANE_VALUE | typeof MAIN_PANE_VALUE) {
    const queryClient = new QueryClient();

    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <I18nextProvider i18n={i18n}>
            <CoreRegistriesProvider>
              <PaneFocusProvider value={PANE_FOCUS_VALUE}>
                <PaneProvider value={paneValue}>
                  <NewTabLauncherProvider value={LAUNCHER_VALUE}>
                    <NewTabPanel />
                  </NewTabLauncherProvider>
                </PaneProvider>
              </PaneFocusProvider>
            </CoreRegistriesProvider>
          </I18nextProvider>
        </QueryClientProvider>,
      );
    });

    return Array.from(host.querySelectorAll('[data-new-tab-launcher-row="true"]')).map((node) =>
      node.getAttribute("data-testid"),
    );
  }

  it("places plugin workspace panels right after built-in tabs and keeps rail and header gaps uniform", () => {
    const renderedRowIds = renderPanel(PANE_VALUE);
    const pluginRowId = "workspace-new-tab-plugin:launcher-plugin:decision";
    const pluginIndex = renderedRowIds.indexOf(pluginRowId);
    // Agents live in the Main panel, so the Side panel launcher never offers them.
    expect(renderedRowIds).not.toContain("workspace-new-tab-agent");
    expect(renderedRowIds[0]).toBe("workspace-new-tab-changes");
    expect(renderedRowIds[1]).toBe("workspace-new-tab-terminal");
    expect(pluginIndex).toBeGreaterThan(1);
    const lastBuiltInId = renderedRowIds[pluginIndex - 1];

    const box = (selector: string) => {
      const node = host.querySelector(selector);
      expect(node).not.toBeNull();
      return node!.getBoundingClientRect();
    };

    const firstBox = box(`[data-testid="${renderedRowIds[0]}"]`);
    const secondBox = box(`[data-testid="${renderedRowIds[1]}"]`);
    const lastBuiltInBox = box(`[data-testid="${lastBuiltInId}"]`);
    const decisionBox = box(`[data-testid="${pluginRowId}"]`);
    const firstProfileBox = box('[data-testid="workspace-new-tab-terminal-profile:claude"]');
    const profileLabel = Array.from(host.querySelectorAll("*")).find(
      (node) => node.children.length === 0 && node.textContent === "Terminal profiles",
    );
    expect(profileLabel?.parentElement).toBeTruthy();
    const profileHeaderBox = profileLabel!.parentElement!.getBoundingClientRect();

    expect(Math.round(secondBox.top - firstBox.bottom)).toBe(4);
    expect(Math.round(decisionBox.top - lastBuiltInBox.bottom)).toBe(4);
    expect(Math.round(profileHeaderBox.top - decisionBox.bottom)).toBe(32);
    expect(Math.round(firstProfileBox.top - profileHeaderBox.bottom)).toBe(4);
  });

  it("offers no terminal launchers in the Main panel", () => {
    const renderedRowIds = renderPanel(MAIN_PANE_VALUE);

    // Terminals live in the Side panel; a Main panel launch would replace into a host that refuses them.
    expect(renderedRowIds).toContain("workspace-new-tab-agent");
    expect(renderedRowIds).not.toContain("workspace-new-tab-terminal");
    expect(
      renderedRowIds.filter((id) => id?.startsWith("workspace-new-tab-terminal-profile:")),
    ).toEqual([]);
  });
});
