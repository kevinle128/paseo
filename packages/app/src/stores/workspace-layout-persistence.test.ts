import { indexedDB, IDBKeyRange } from "fake-indexeddb";
import { expect, it, vi } from "vitest";
import type { StateStorage } from "zustand/middleware";
import {
  createWorkspaceLayoutStore,
  collectAllTabs,
  findPaneById,
  migrateTabsToPanelHosts,
  selectExplorerSidebarPaneId,
} from "./workspace-layout-store";
import { killOrphanedTerminals } from "@/workspace-tabs/orphaned-terminals";
import { deriveWorkspacePaneState } from "../screens/workspace/workspace-pane-state";
import { selectVisibleAgentIds } from "../screens/workspace/visible-agent-ids";

Object.assign(globalThis, { indexedDB, IDBKeyRange });

it("skips unchanged reconciliations and immediately saves real layout changes", async () => {
  const values = new Map<string, string>();
  let writes = 0;
  const storage: StateStorage = {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => {
      writes += 1;
      values.set(name, value);
    },
    removeItem: (name) => {
      values.delete(name);
    },
  };
  const store = createWorkspaceLayoutStore(undefined, storage);
  await store.persist.rehydrate();
  const workspaceKey = "server:workspace";
  const openAgent = (agentId: string) =>
    store.getState().openTab({
      workspaceKey,
      target: { kind: "agent", agentId },
      intent: "reveal",
    });
  openAgent("agent-1");
  const layout = store.getState().layoutByWorkspace[workspaceKey];
  const writesBefore = writes;
  expect(writesBefore).toBe(1);
  for (let index = 0; index < 50; index += 1) {
    store.getState().reconcileTabs(workspaceKey, {
      agentsHydrated: true,
      terminalsHydrated: true,
      activeAgentIds: ["agent-1"],
      autoOpenAgentIds: ["agent-1"],
      knownTerminalIds: [],
      standaloneTerminalIds: [],
    });
  }
  expect(store.getState().layoutByWorkspace[workspaceKey]).toBe(layout);
  expect(writes).toBe(writesBefore);

  openAgent("agent-2");
  expect(writes).toBe(writesBefore + 1);
  const restored = createWorkspaceLayoutStore(undefined, storage);
  await restored.persist.rehydrate();
  expect(restored.getState().layoutByWorkspace[workspaceKey]).toEqual(
    store.getState().layoutByWorkspace[workspaceKey],
  );
});

it("hydrates a saved preview collision and persists the repaired identities", async () => {
  const workspaceKey = "server:workspace";
  const duplicateId = "agent_a";
  const values = new Map([
    [
      "workspace-layout-state",
      JSON.stringify({
        version: 2,
        state: {
          layoutByWorkspace: {
            [workspaceKey]: {
              root: {
                kind: "group",
                group: {
                  id: "split",
                  direction: "horizontal",
                  sizes: [0.5, 0.5],
                  children: [
                    { id: "main", agentId: "b" },
                    { id: "right", agentId: "a" },
                  ].map(({ id, agentId }) => ({
                    kind: "pane",
                    pane: {
                      id,
                      tabIds: [duplicateId],
                      focusedTabId: duplicateId,
                      tabs: [
                        { tabId: duplicateId, target: { kind: "agent", agentId }, createdAt: 1 },
                      ],
                    },
                  })),
                },
              },
              focusedPaneId: "right",
            },
          },
        },
      }),
    ],
  ]);
  const storage: StateStorage = {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => {
      values.set(name, value);
    },
    removeItem: (name) => {
      values.delete(name);
    },
  };
  const store = createWorkspaceLayoutStore(undefined, storage);
  await store.persist.rehydrate();
  const layout = store.getState().layoutByWorkspace[workspaceKey];
  const tabs = collectAllTabs(layout.root);

  expect(tabs.filter((tab) => tab.target.kind === "agent").map((tab) => tab.tabId)).toEqual([
    "agent_b",
    "agent_a",
  ]);
  expect(
    deriveWorkspacePaneState({ layout, tabs, paneId: "main" }).activeTab?.descriptor.target,
  ).toEqual({
    kind: "agent",
    agentId: "b",
  });
  expect(
    deriveWorkspacePaneState({ layout, tabs, paneId: "right" }).activeTab?.descriptor.target,
  ).toEqual({
    kind: "agent",
    agentId: "a",
  });
  store.getState().focusTab(workspaceKey, "agent_b");
  expect(store.getState().layoutByWorkspace[workspaceKey].focusedPaneId).toBe("main");

  const reloaded = createWorkspaceLayoutStore(undefined, storage);
  await reloaded.persist.rehydrate();
  expect(reloaded.getState().layoutByWorkspace[workspaceKey]).toEqual(
    store.getState().layoutByWorkspace[workspaceKey],
  );
});

it("keeps the saved layout when the shell publishes its layout mode before hydration", async () => {
  const values = new Map<string, string>();
  const storage: StateStorage = {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => {
      values.set(name, value);
    },
    removeItem: (name) => {
      values.delete(name);
    },
  };
  const workspaceKey = "server:workspace";
  const saved = createWorkspaceLayoutStore(undefined, storage);
  await saved.persist.rehydrate();
  saved.getState().openTab({
    workspaceKey,
    target: { kind: "agent", agentId: "agent-notes" },
    intent: "reveal",
  });

  // A page load: the shell publishes its mode from the first commit, before the read settles.
  const loaded = createWorkspaceLayoutStore(undefined, storage);
  loaded.getState().setLayoutMode("single-pane");
  await new Promise<void>((resolve) => loaded.persist.onFinishHydration(() => resolve()));
  expect(loaded.getState().layoutByWorkspace[workspaceKey]).toEqual(
    saved.getState().layoutByWorkspace[workspaceKey],
  );

  // Leaving the page before any other layout change must not lose the tabs.
  const reloaded = createWorkspaceLayoutStore(undefined, storage);
  await reloaded.persist.rehydrate();
  expect(reloaded.getState().layoutByWorkspace[workspaceKey]).toEqual(
    saved.getState().layoutByWorkspace[workspaceKey],
  );
});

it("keeps every saved layout when a draft tab's setup carries a nested provider option", async () => {
  const values = new Map<string, string>();
  const storage: StateStorage = {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => {
      values.set(name, value);
    },
    removeItem: (name) => {
      values.delete(name);
    },
  };
  const store = createWorkspaceLayoutStore(undefined, storage);
  await store.persist.rehydrate();
  store.getState().openTab({
    workspaceKey: "server:kept",
    target: { kind: "agent", agentId: "agent-1" },
    intent: "reveal",
  });
  store.getState().openTab({
    workspaceKey: "server:forked",
    target: {
      kind: "draft",
      draftId: "draft-1",
      setup: {
        provider: "codex",
        cwd: "/repo",
        modeId: null,
        model: null,
        thinkingOptionId: null,
        providerOptions: { sandbox_workspace_write: { network_access: true }, max_turns: 3 },
      },
    },
    intent: "reveal",
  });

  const restored = createWorkspaceLayoutStore(undefined, storage);
  await restored.persist.rehydrate();

  expect(Object.keys(restored.getState().layoutByWorkspace).sort()).toEqual([
    "server:forked",
    "server:kept",
  ]);
  expect(JSON.stringify(restored.getState().layoutByWorkspace["server:forked"])).toContain(
    "network_access",
  );
});

it.each([1, 2])(
  "restores the agent pane after parked focus in storage version %i",
  async (version) => {
    const values = new Map<string, string>();
    const storage: StateStorage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value);
      },
      removeItem: (key) => {
        values.delete(key);
      },
    };
    const key = "host:workspace";
    const source = createWorkspaceLayoutStore(undefined, storage);
    await source.persist.rehydrate();
    source.getState().setLayoutMode("compact");
    source.getState().openTab({
      workspaceKey: key,
      target: { kind: "agent", agentId: "agent-a" },
      intent: "reveal",
    });
    source.getState().unfocusPane(key);
    expect(source.getState().layoutByWorkspace[key].focusedPaneId).toBeNull();
    const persisted = JSON.parse(values.get("workspace-layout-state")!);
    persisted.version = version;
    values.set("workspace-layout-state", JSON.stringify(persisted));
    const restored = createWorkspaceLayoutStore(undefined, storage);
    restored.getState().setLayoutMode("compact");
    await restored.persist.rehydrate();
    restored.getState().reconcileTabs(key, {
      agentsHydrated: true,
      terminalsHydrated: true,
      activeAgentIds: ["agent-a"],
      autoOpenAgentIds: ["agent-a"],
      knownTerminalIds: [],
      standaloneTerminalIds: [],
    });
    const layout = restored.getState().layoutByWorkspace[key];
    const tabs = collectAllTabs(layout.root);
    const restoredExplorerId = selectExplorerSidebarPaneId(restored.getState(), key);
    const main = deriveWorkspacePaneState({ layout, tabs });
    const visible = selectVisibleAgentIds({
      layout,
      tabs,
      routeFocused: true,
      focusedPaneOnly: true,
      explorerPaneId: restoredExplorerId,
      explorerVisible: false,
    });
    expect(layout.focusedPaneId).toBe("main");
    expect(main.activeTab?.descriptor.target).toEqual({ kind: "agent", agentId: "agent-a" });
    expect(main.tabs.map((t) => t.descriptor.kind)).toEqual(["agent"]);
    expect(visible).toEqual(["agent-a"]);
  },
);

it("hydrates legacy plugin tabs without params or identityKey and round-trips parameterized plugin tabs", async () => {
  const workspaceKey = "server:workspace";
  const values = new Map([
    [
      "workspace-layout-state",
      JSON.stringify({
        version: 2,
        state: {
          layoutByWorkspace: {
            [workspaceKey]: {
              root: {
                kind: "pane",
                pane: {
                  id: "main",
                  tabIds: ["plugin_workspace_6_review_8_overview"],
                  focusedTabId: "plugin_workspace_6_review_8_overview",
                  tabs: [
                    {
                      tabId: "plugin_workspace_6_review_8_overview",
                      target: {
                        kind: "plugin",
                        pluginId: "review",
                        panelId: "overview",
                        context: "workspace",
                      },
                      createdAt: 1,
                    },
                  ],
                },
              },
              focusedPaneId: "main",
            },
          },
        },
      }),
    ],
  ]);
  const storage: StateStorage = {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => {
      values.set(name, value);
    },
    removeItem: (name) => {
      values.delete(name);
    },
  };
  const store = createWorkspaceLayoutStore(undefined, storage);
  await store.persist.rehydrate();
  expect(collectAllTabs(store.getState().layoutByWorkspace[workspaceKey].root)[0]?.target).toEqual({
    kind: "plugin",
    pluginId: "review",
    panelId: "overview",
    context: "workspace",
  });

  store.getState().openTab({
    workspaceKey,
    target: {
      kind: "plugin",
      pluginId: "review",
      panelId: "pr",
      context: "workspace",
      params: { prNumber: 42, commentId: "c1" },
      identityKey: "42",
    },
    intent: "reveal",
  });
  store.getState().openTab({
    workspaceKey,
    target: {
      kind: "plugin",
      pluginId: "review",
      panelId: "notes",
      context: "agent",
      agentId: "agent-1",
      params: { line: 9 },
      identityKey: "agent-1:9",
    },
    intent: "reveal",
  });

  const restored = createWorkspaceLayoutStore(undefined, storage);
  await restored.persist.rehydrate();
  expect(
    collectAllTabs(restored.getState().layoutByWorkspace[workspaceKey].root).map(
      (tab) => tab.target,
    ),
  ).toEqual(
    expect.arrayContaining([
      {
        kind: "plugin",
        pluginId: "review",
        panelId: "overview",
        context: "workspace",
      },
      {
        kind: "plugin",
        pluginId: "review",
        panelId: "pr",
        context: "workspace",
        params: { prNumber: 42, commentId: "c1" },
        identityKey: "42",
      },
      {
        kind: "plugin",
        pluginId: "review",
        panelId: "notes",
        context: "agent",
        agentId: "agent-1",
        params: { line: 9 },
        identityKey: "agent-1:9",
      },
    ]),
  );
});

function savedLayoutStorage(layout: unknown, explorerPaneId = "explorer"): StateStorage {
  const values = new Map([
    [
      "workspace-layout-state",
      JSON.stringify({
        version: 2,
        state: {
          layoutByWorkspace: { "host-a:workspace": layout },
          explorerSidebarPaneIdByWorkspace: { "host-a:workspace": explorerPaneId },
        },
      }),
    ],
  ]);
  return {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => {
      values.set(name, value);
    },
    removeItem: (name) => {
      values.delete(name);
    },
  };
}

function savedPane(id: string, targets: Array<{ tabId: string; target: unknown }>, hidden = false) {
  return {
    kind: "pane",
    pane: {
      id,
      tabIds: targets.map((tab) => tab.tabId),
      focusedTabId: targets[0]?.tabId ?? null,
      tabs: targets.map((tab) => ({ ...tab, createdAt: 1 })),
      ...(hidden ? { hidden: true } : {}),
    },
  };
}

it("moves each tab to its own panel on load and queues removed terminals once", async () => {
  const agentTab = { tabId: "agent_a", target: { kind: "agent", agentId: "a" } };
  const pluginTab = {
    tabId: "plugin_workspace_6_review_8_overview",
    target: { kind: "plugin", pluginId: "review", panelId: "overview", context: "workspace" },
  };
  const storage = savedLayoutStorage({
    root: {
      kind: "group",
      group: {
        id: "split",
        direction: "horizontal",
        sizes: [0.78, 0.22],
        children: [
          savedPane("main", [
            { tabId: "terminal_t1", target: { kind: "terminal", terminalId: "t1" } },
            { tabId: "file_a.ts", target: { kind: "file", path: "a.ts" } },
            pluginTab,
          ]),
          savedPane("explorer", [
            { tabId: "files", target: { kind: "files" } },
            { tabId: "changes_tree", target: { kind: "changes_tree" } },
            agentTab,
          ]),
        ],
      },
    },
    focusedPaneId: "main",
  });

  const store = createWorkspaceLayoutStore(undefined, storage);
  await store.persist.rehydrate();
  const layout = store.getState().layoutByWorkspace["host-a:workspace"];
  const kindsIn = (paneId: string) =>
    collectAllTabs(layout.root)
      .filter((tab) => findPaneById(layout.root, paneId)?.tabIds.includes(tab.tabId))
      .map((tab) => tab.target.kind);

  expect(kindsIn("main")).toEqual(["plugin", "agent"]);
  expect(kindsIn("explorer")).toEqual(["files", "changes_tree"]);

  const killTerminal = vi.fn().mockResolvedValue({ success: true });
  await killOrphanedTerminals("host-a", { killTerminal });
  await killOrphanedTerminals("host-a", { killTerminal });
  expect(killTerminal.mock.calls).toEqual([["t1"]]);

  // Any later change saves the migrated layout; loading that saves nothing to kill.
  store.getState().openTab({
    workspaceKey: "host-a:workspace",
    target: { kind: "agent", agentId: "b" },
    intent: "reveal",
  });
  const reloaded = createWorkspaceLayoutStore(undefined, storage);
  await reloaded.persist.rehydrate();
  const again = reloaded.getState().layoutByWorkspace["host-a:workspace"];
  expect(
    collectAllTabs(again.root)
      .map((tab) => tab.target.kind)
      .sort(),
  ).toEqual(["agent", "agent", "changes_tree", "files", "plugin"]);
  await killOrphanedTerminals("host-a", { killTerminal });
  expect(killTerminal).toHaveBeenCalledTimes(1);
});

it("keeps a terminal alive when the Side panel still holds a tab for it", async () => {
  const storage = savedLayoutStorage({
    root: {
      kind: "group",
      group: {
        id: "split",
        direction: "horizontal",
        sizes: [0.78, 0.22],
        children: [
          savedPane("main", [
            { tabId: "agent_a", target: { kind: "agent", agentId: "a" } },
            { tabId: "terminal_shared_main", target: { kind: "terminal", terminalId: "shared" } },
          ]),
          savedPane("explorer", [
            { tabId: "terminal_shared", target: { kind: "terminal", terminalId: "shared" } },
          ]),
        ],
      },
    },
    focusedPaneId: "main",
  });

  const store = createWorkspaceLayoutStore(undefined, storage);
  await store.persist.rehydrate();
  const layout = store.getState().layoutByWorkspace["host-a:workspace"];
  expect(collectAllTabs(layout.root).filter((tab) => tab.target.kind === "terminal")).toHaveLength(
    1,
  );

  const killTerminal = vi.fn().mockResolvedValue({ success: true });
  await killOrphanedTerminals("host-a", { killTerminal });
  expect(killTerminal).not.toHaveBeenCalled();
});

it("running the panel migration on its own output changes nothing", async () => {
  const storage = savedLayoutStorage({
    root: {
      kind: "group",
      group: {
        id: "split",
        direction: "horizontal",
        sizes: [0.78, 0.22],
        children: [
          savedPane("main", [{ tabId: "file_a.ts", target: { kind: "file", path: "a.ts" } }]),
          savedPane("explorer", [{ tabId: "agent_a", target: { kind: "agent", agentId: "a" } }]),
        ],
      },
    },
    focusedPaneId: "main",
  });
  const store = createWorkspaceLayoutStore(undefined, storage);
  await store.persist.rehydrate();
  const layout = store.getState().layoutByWorkspace["host-a:workspace"];

  const result = migrateTabsToPanelHosts({ layout, explorerSidebarPaneId: "explorer" });

  expect(result.layout).toEqual(layout);
  expect(result.removedTerminalIds).toEqual([]);
});

it("moves an Explorer agent into a Main pane that survives when the focused pane held only tool tabs", async () => {
  const storage = savedLayoutStorage({
    root: {
      kind: "group",
      group: {
        id: "split",
        direction: "horizontal",
        sizes: [0.4, 0.4, 0.2],
        children: [
          savedPane("main", [{ tabId: "file_a.ts", target: { kind: "file", path: "a.ts" } }]),
          savedPane("second", [{ tabId: "agent_b", target: { kind: "agent", agentId: "b" } }]),
          savedPane("explorer", [{ tabId: "agent_a", target: { kind: "agent", agentId: "a" } }]),
        ],
      },
    },
    focusedPaneId: "main",
  });

  const store = createWorkspaceLayoutStore(undefined, storage);
  await store.persist.rehydrate();

  const layout = store.getState().layoutByWorkspace["host-a:workspace"];
  expect(findPaneById(layout.root, "main")).toBeNull();
  expect(findPaneById(layout.root, "second")?.tabIds).toEqual(["agent_b", "agent_a"]);
  expect(layout.focusedPaneId).toBe("second");
  expect(findPaneById(layout.root, "explorer")?.tabIds).toEqual([]);
});

it("restores a side chat tab in the Side panel after a reload and a reconcile", async () => {
  const values = new Map<string, string>();
  const storage: StateStorage = {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => {
      values.set(name, value);
    },
    removeItem: (name) => {
      values.delete(name);
    },
  };
  const store = createWorkspaceLayoutStore(undefined, storage);
  await store.persist.rehydrate();
  const workspaceKey = "server:workspace";
  const paneId = store.getState().ensureExplorerSidebar(workspaceKey);
  const tabId = store.getState().openTab({
    workspaceKey,
    target: { kind: "side_chat", agentId: "side-1", workspaceId: "workspace" },
    intent: "reveal",
    placement: paneId ? { mode: "prefer", paneId } : undefined,
  });

  const restored = createWorkspaceLayoutStore(undefined, storage);
  await restored.persist.rehydrate();
  restored.getState().reconcileTabs(workspaceKey, {
    agentsHydrated: true,
    terminalsHydrated: true,
    activeAgentIds: [],
    autoOpenAgentIds: [],
    knownTerminalIds: [],
    standaloneTerminalIds: [],
  });

  const layout = restored.getState().layoutByWorkspace[workspaceKey];
  const explorerId = selectExplorerSidebarPaneId(restored.getState(), workspaceKey);
  expect(findPaneById(layout.root, explorerId ?? "")?.tabIds).toContain(tabId);
  expect(collectAllTabs(layout.root).find((tab) => tab.tabId === tabId)?.target).toEqual({
    kind: "side_chat",
    agentId: "side-1",
    workspaceId: "workspace",
  });
});
