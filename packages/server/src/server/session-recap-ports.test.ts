import { describe, expect, it, vi } from "vitest";
import type { AgentLatestRecap } from "@getpaseo/protocol/messages";
import type { AgentManager } from "./agent/agent-manager.js";
import type { ProviderSnapshotEntry } from "./agent/agent-sdk-types.js";
import type { StoredAgentRecord } from "./agent/agent-storage.js";
import { createSessionRecapPorts } from "./session-recap-ports.js";

const NOW = Date.parse("2026-12-10T12:00:00.000Z");
const DAY = 24 * 60 * 60_000;
const RECAP: AgentLatestRecap = {
  text: "recap",
  provider: "claude",
  model: "haiku",
  modelLabel: null,
  createdAt: new Date(NOW).toISOString(),
  afterSeq: 4,
  epoch: "e1",
};

function record(overrides: Partial<StoredAgentRecord> & { id: string }): StoredAgentRecord {
  return {
    provider: "claude",
    cwd: process.cwd(),
    createdAt: new Date(NOW - DAY).toISOString(),
    updatedAt: new Date(NOW - 10 * 60_000).toISOString(),
    labels: {},
    metadata: {},
    lastStatus: "closed",
    ...overrides,
  } as StoredAgentRecord;
}

function entry(provider: string, label: string): ProviderSnapshotEntry {
  return {
    provider,
    label,
    enabled: true,
    status: "ready",
    models: [],
  } as unknown as ProviderSnapshotEntry;
}

function setup(
  options: {
    records?: StoredAgentRecord[];
    loadedIds?: string[];
    noProviders?: boolean;
    withLifecycle?: boolean;
  } = {},
) {
  const records = options.records ?? [];
  const loaded = new Set(options.loadedIds ?? []);
  const infos: Array<{ bindings: object; message: string }> = [];
  const attempted: string[] = [];
  const failing = new Set<string>();
  const manager = {
    listAgents: () =>
      [...loaded].map((id) => ({
        id,
        cwd: process.cwd(),
        lifecycle: "idle",
        updatedAt: new Date(NOW - 60_000),
      })),
    getAgent: (id: string) => (loaded.has(id) ? { id } : null),
    fetchTimeline: vi.fn(async (id: string) => {
      if (!records.some((candidate) => candidate.id === id) && !loaded.has(id)) {
        throw new Error(`Unknown agent '${id}'`);
      }
      return { epoch: "e1", rows: [] };
    }),
    setLatestRecap: vi.fn(
      async (id: string, _recap: AgentLatestRecap): Promise<StoredAgentRecord | null> =>
        records.find((candidate) => candidate.id === id) ?? null,
    ),
    createAgent: vi.fn(async (config: { provider: string }) => {
      attempted.push(config.provider);
      return { id: `run-${attempted.length}` };
    }),
    getProviderAvailability: vi.fn(async (provider: string) => ({
      provider,
      available: true,
      error: null,
    })),
    runAgent: vi.fn(async (id: string) => {
      const provider = attempted[Number(id.slice(4)) - 1];
      if (failing.has(provider))
        throw new Error("Agent response did not match the required JSON schema");
      return { finalText: '{"recap":"Next, run the tests."}' };
    }),
    closeAgent: vi.fn(async () => {}),
    deleteAgentState: vi.fn(async () => {}),
  } as unknown as AgentManager;
  const storage = {
    get: async (id: string) => records.find((candidate) => candidate.id === id) ?? null,
    listActive: async () => records.filter((candidate) => !candidate.archivedAt),
    setLatestRecap: vi.fn(
      async (id: string, _recap: AgentLatestRecap): Promise<StoredAgentRecord | null> =>
        records.find((candidate) => candidate.id === id) ?? null,
    ),
  };
  const lifecycle = { emit: vi.fn() };
  const ports = createSessionRecapPorts({
    agentManager: manager,
    agentStorage: storage,
    readConfig: () => ({
      sessionRecap: {
        enabled: true,
        providers: options.noProviders
          ? {}
          : { claude: { model: "haiku" }, codex: { model: "luna" } },
      },
    }),
    readProviderEntries: () => [entry("claude", "Claude"), entry("codex", "Codex")],
    lastAgentViewedAtMs: () => null,
    lifecycle: options.withLifecycle === false ? undefined : lifecycle,
    logger: {
      info: (bindings, message) => infos.push({ bindings, message: message ?? "" }),
      warn: () => {},
    },
    now: () => NOW,
  });
  return { ports, manager, storage, lifecycle, infos, attempted, failing };
}

describe("createSessionRecapPorts", () => {
  it("lists stored closed agents from the last seven days next to the loaded ones", async () => {
    const { ports } = setup({
      loadedIds: ["live"],
      records: [
        record({ id: "live", lastStatus: "idle" }),
        record({ id: "closed-recent" }),
        record({ id: "closed-old", updatedAt: new Date(NOW - 8 * DAY).toISOString() }),
        record({ id: "archived", archivedAt: new Date(NOW).toISOString() }),
        record({ id: "crashed-running", lastStatus: "running" }),
        record({ id: "closed-internal", internal: true }),
      ],
    });
    const agents = await ports.listAgents();
    expect(agents.map((agent) => [agent.id, agent.lifecycle])).toEqual([
      ["live", "idle"],
      ["closed-recent", "closed"],
      ["crashed-running", "closed"],
      ["closed-internal", "closed"],
    ]);
    expect(agents.find((agent) => agent.id === "closed-internal")?.internal).toBe(true);
  });

  it("reads the timeline of a closed agent from storage, and treats an unknown agent as empty", async () => {
    const { ports, manager } = setup({ records: [record({ id: "closed" })] });
    expect(await ports.readConversation("closed")).toEqual({ epoch: "e1", rows: [] });
    expect(await ports.readConversation("gone")).toBeNull();
    expect(manager.fetchTimeline).toHaveBeenCalledWith("closed", { direction: "tail", limit: 30 });
  });

  it("stores the recap of a closed agent in storage without loading it", async () => {
    const { ports, manager, storage } = setup({ records: [record({ id: "closed" })] });
    await ports.store("closed", RECAP);
    expect(storage.setLatestRecap).toHaveBeenCalledWith("closed", RECAP);
    expect(manager.setLatestRecap).not.toHaveBeenCalled();
  });

  it("stores the recap of a loaded agent through the manager", async () => {
    const { ports, manager, storage } = setup({
      loadedIds: ["live"],
      records: [record({ id: "live", lastStatus: "idle" })],
    });
    await ports.store("live", RECAP);
    expect(manager.setLatestRecap).toHaveBeenCalledWith("live", RECAP);
    expect(storage.setLatestRecap).not.toHaveBeenCalled();
  });

  describe("recap hook", () => {
    const EVENT_RECAP = { text: RECAP.text, at: RECAP.createdAt };

    it("tells plugins about the recap of a loaded agent, built from the committed record", async () => {
      const { ports, lifecycle } = setup({
        loadedIds: ["live"],
        records: [record({ id: "live", lastStatus: "idle", metadata: { plane: { task: "T-1" } } })],
      });
      await ports.store("live", RECAP);
      expect(lifecycle.emit).toHaveBeenCalledTimes(1);
      expect(lifecycle.emit).toHaveBeenCalledWith("agent.recap.after", {
        agent: expect.objectContaining({ id: "live", metadata: { plane: { task: "T-1" } } }),
        recap: EVENT_RECAP,
      });
    });

    it("tells plugins about the recap of a closed agent", async () => {
      const { ports, lifecycle } = setup({
        records: [record({ id: "closed", metadata: { plane: { task: "T-2" } } })],
      });
      await ports.store("closed", RECAP);
      expect(lifecycle.emit).toHaveBeenCalledTimes(1);
      expect(lifecycle.emit).toHaveBeenCalledWith("agent.recap.after", {
        agent: expect.objectContaining({ id: "closed", metadata: { plane: { task: "T-2" } } }),
        recap: EVENT_RECAP,
      });
    });

    it("sends only the text and the time, not the other fields of the stored recap", async () => {
      const { ports, lifecycle } = setup({ records: [record({ id: "closed" })] });
      await ports.store("closed", RECAP);
      const [, event] = lifecycle.emit.mock.calls[0];
      expect(Object.keys(event.recap).sort()).toEqual(["at", "text"]);
    });

    it("emits nothing and rejects when the write throws", async () => {
      const { ports, lifecycle, storage } = setup({ records: [record({ id: "closed" })] });
      storage.setLatestRecap.mockRejectedValueOnce(new Error("disk full"));
      await expect(ports.store("closed", RECAP)).rejects.toThrow("disk full");
      expect(lifecycle.emit).not.toHaveBeenCalled();
    });

    it("emits nothing when storage skipped the write", async () => {
      const { ports, lifecycle, storage, manager } = setup({
        loadedIds: ["live"],
        records: [record({ id: "live" }), record({ id: "closed" })],
      });
      storage.setLatestRecap.mockResolvedValueOnce(null);
      vi.mocked(manager.setLatestRecap).mockResolvedValueOnce(null);
      await ports.store("closed", RECAP);
      await ports.store("live", RECAP);
      expect(lifecycle.emit).not.toHaveBeenCalled();
    });

    it.each([
      ["archived", { archivedAt: new Date(NOW).toISOString() }],
      ["internal", { internal: true }],
      ["background", { background: true }],
    ])("emits nothing when the committed record is %s", async (_name, overrides) => {
      const { ports, lifecycle } = setup({ records: [record({ id: "closed", ...overrides })] });
      await ports.store("closed", RECAP);
      expect(lifecycle.emit).not.toHaveBeenCalled();
    });

    it("stores the recap when no lifecycle is given", async () => {
      const { ports, storage } = setup({
        records: [record({ id: "closed" })],
        withLifecycle: false,
      });
      await ports.store("closed", RECAP);
      expect(storage.setLatestRecap).toHaveBeenCalledWith("closed", RECAP);
    });
  });

  it("refuses a folder that does not exist without starting a provider", async () => {
    const { ports, manager } = setup();
    await expect(
      ports.generate({
        agentId: "closed",
        cwd: "/this/folder/does/not/exist",
        items: [],
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("does not exist");
    expect(manager.getProviderAvailability).not.toHaveBeenCalled();
  });

  it("reports that no provider is configured", () => {
    const { ports } = setup({ noProviders: true });
    expect(ports.providerStatus()).toBe("none");
  });

  it("leaves a provider that failed out of later runs, and skips quietly when all of them failed", async () => {
    const { ports, attempted, failing, infos } = setup();
    const input = {
      agentId: "a",
      cwd: process.cwd(),
      items: [],
      signal: new AbortController().signal,
    };
    failing.add("claude");
    // Providers run in label order: Claude first. Its failure also counts when Codex answers.
    const first = await ports.generate(input);
    expect(first?.provider).toBe("codex");
    expect(attempted).toEqual(["claude", "codex"]);
    expect(ports.providerStatus()).toBe("ready");
    expect(infos.filter((line) => line.message.startsWith("Session recap:"))).toEqual([
      {
        bindings: { agentId: "a", provider: "claude" },
        message: "Session recap: provider failed, leaving it out for 30 min",
      },
    ]);

    attempted.length = 0;
    const second = await ports.generate(input);
    expect(second?.provider).toBe("codex");
    expect(attempted).toEqual(["codex"]);

    failing.add("codex");
    await expect(ports.generate(input)).rejects.toThrow();
    expect(ports.providerStatus()).toBe("cooling");
    attempted.length = 0;
    expect(await ports.generate(input)).toBeNull();
    expect(attempted).toEqual([]);
  });
});
