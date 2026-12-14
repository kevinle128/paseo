import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildDraftStoreKey, generateDraftId } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { useSessionStore, type Agent } from "@/stores/session-store";
import type { InstalledPlugin } from "../types";
import { readPaneMetadata, resolveComposerPane } from "./pane-metadata";

const serverId = "host-1";
const plugin = { id: "tasks", serverId } as unknown as InstalledPlugin;

function agent(id: string, metadata: Agent["metadata"]): Agent {
  return {
    serverId,
    id,
    provider: "claude",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: new Date(),
    updatedAt: new Date(),
    lastUserMessageAt: null,
    lastActivityAt: new Date(),
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: "default",
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: null,
    cwd: "/repo",
    workspaceId: "workspace-1",
    model: null,
    parentAgentId: null,
    labels: {},
    archivedAt: null,
    metadata,
  };
}

function publishAgents(...agents: Agent[]) {
  useSessionStore.getState().setAgents(serverId, new Map(agents.map((a) => [a.id, a])));
}

function patchDraft(draftId: string, patch: Record<string, string>) {
  useDraftStore.getState().patchDraftMetadata({
    draftKey: buildDraftStoreKey({ serverId, agentId: "", draftId }),
    patch,
  });
}

beforeEach(() => {
  useDraftStore.setState({ drafts: {}, metadataByDraftKey: {} });
  useSessionStore.getState().initializeSession(serverId, {} as never);
});

afterEach(() => {
  useSessionStore.getState().clearSession(serverId);
});

describe("resolveComposerPane", () => {
  it("names a pane with an agent by the agent", () => {
    expect(
      resolveComposerPane({
        workspaceId: "ws-1",
        agentId: "agent-1",
        draftId: null,
        isDraftComposer: false,
      }),
    ).toEqual({ workspaceId: "ws-1", agentId: "agent-1", draftId: null });
  });

  it("names a pane with no agent by its draft tab", () => {
    expect(
      resolveComposerPane({
        workspaceId: "ws-1",
        agentId: "tab-1",
        draftId: "draft_a",
        isDraftComposer: true,
      }),
    ).toEqual({ workspaceId: "ws-1", agentId: null, draftId: "draft_a" });
  });

  it("gives two draft tabs in the same workspace different draft ids", () => {
    const first = generateDraftId();
    const second = generateDraftId();
    expect(first).not.toBe(second);
    const panes = [first, second].map((draftId) =>
      resolveComposerPane({
        workspaceId: "ws-1",
        agentId: draftId,
        draftId,
        isDraftComposer: true,
      }),
    );
    expect(panes[0]?.draftId).not.toBe(panes[1]?.draftId);
  });
});

describe("readPaneMetadata", () => {
  it("reads a running agent's live metadata", () => {
    publishAgents(agent("agent-1", { task: "A" }));
    expect(readPaneMetadata(plugin, { agentId: "agent-1", draftId: null })).toEqual({ task: "A" });

    publishAgents(agent("agent-1", { task: "B" }));
    expect(readPaneMetadata(plugin, { agentId: "agent-1", draftId: null })).toEqual({ task: "B" });
  });

  it("gives null for an agent that is not running", () => {
    publishAgents();
    expect(readPaneMetadata(plugin, { agentId: "gone", draftId: null })).toBeNull();
  });

  it("reads a draft's metadata after setMetadata, and keeps two drafts apart", () => {
    const first = generateDraftId();
    const second = generateDraftId();
    expect(readPaneMetadata(plugin, { agentId: null, draftId: first })).toEqual({});

    patchDraft(first, { task: "A" });
    expect(readPaneMetadata(plugin, { agentId: null, draftId: first })).toEqual({ task: "A" });
    expect(readPaneMetadata(plugin, { agentId: null, draftId: second })).toEqual({});

    patchDraft(first, { task: "B" });
    expect(readPaneMetadata(plugin, { agentId: null, draftId: first })).toEqual({ task: "B" });
  });

  it("gives a copy the plugin cannot change", () => {
    const draftId = generateDraftId();
    patchDraft(draftId, { task: "A" });
    const read = readPaneMetadata(plugin, { agentId: null, draftId });
    expect(Object.isFrozen(read)).toBe(true);
  });

  it("rejects a pane that names both or neither", () => {
    expect(() => readPaneMetadata(plugin, { agentId: "a", draftId: "d" })).toThrow();
    expect(() => readPaneMetadata(plugin, { agentId: null, draftId: null })).toThrow();
  });
});
