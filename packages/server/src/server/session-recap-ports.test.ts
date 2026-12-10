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
  options: { records?: StoredAgentRecord[]; loadedIds?: string[]; noProviders?: boolean } = {},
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
    setLatestRecap: vi.fn(async () => {}),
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
    setLatestRecap: vi.fn(async () => {}),
  };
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
    logger: {
      info: (bindings, message) => infos.push({ bindings, message: message ?? "" }),
      warn: () => {},
    },
    now: () => NOW,
  });
  return { ports, manager, storage, infos, attempted, failing };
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
