import { describe, expect, it, vi } from "vitest";
import type { AgentLatestRecap } from "@getpaseo/protocol/messages";
import { StructuredAgentFallbackError } from "./agent/agent-response-loop.js";
import type { AgentManager } from "./agent/agent-manager.js";
import type { AgentTimelineItem } from "./agent/agent-sdk-types.js";
import type { StoredAgentRecord } from "./agent/agent-storage.js";
import { createSessionRecapPorts } from "./session-recap-ports.js";
import {
  RECAP_AWAY_MS,
  SessionRecapService,
  shouldGenerateRecap,
  type GeneratedRecapResult,
  type ProviderStatus,
  type RecapAgentState,
  type RecapAgentSummary,
  type RecapConversation,
  type SessionRecapPorts,
} from "./session-recap-service.js";

const MINUTE = 60_000;

function dueState(overrides: Partial<RecapAgentState> = {}): RecapAgentState {
  return {
    enabled: true,
    internal: false,
    background: false,
    archived: false,
    lifecycle: "idle",
    lastAssistantAtMs: 0,
    lastAssistantSeq: 10,
    activeSinceStart: true,
    epoch: "e1",
    latestRecap: null,
    ...overrides,
  };
}

describe("shouldGenerateRecap", () => {
  const now = RECAP_AWAY_MS + 1;

  it("is due for an idle agent whose last message is old enough", () => {
    expect(shouldGenerateRecap(dueState(), now)).toBe(true);
  });

  it("is due for a closed agent", () => {
    expect(shouldGenerateRecap(dueState({ lifecycle: "closed" }), now)).toBe(true);
  });

  it.each([
    ["the feature is off", { enabled: false }],
    ["the agent is internal", { internal: true }],
    ["the agent is a background agent", { background: true }],
    ["the agent is archived", { archived: true }],
    ["the agent is running", { lifecycle: "running" }],
    ["the last agent message is under five minutes old", { lastAssistantAtMs: 2 * MINUTE }],
    ["there is no agent message", { lastAssistantAtMs: null }],
    ["there is no assistant row", { lastAssistantSeq: null }],
    [
      "nobody viewed it and it got no new message since the daemon started",
      { activeSinceStart: false },
    ],
  ] as Array<[string, Partial<RecapAgentState>]>)("is not due when %s", (_name, overrides) => {
    expect(shouldGenerateRecap(dueState(overrides), now)).toBe(false);
  });

  it("is not due when the stored recap covers the same last row", () => {
    const latestRecap = { createdAt: new Date(0).toISOString(), afterSeq: 10, epoch: "e1" };
    expect(shouldGenerateRecap(dueState({ latestRecap }), now)).toBe(false);
  });

  it.each([
    ["the last row changed", { afterSeq: 8, epoch: "e1" }],
    ["a rewind lowered the last seq", { afterSeq: 30, epoch: "e1" }],
    ["the timeline epoch changed", { afterSeq: 10, epoch: "e0" }],
  ])("is due when %s since the stored recap", (_name, recap) => {
    const latestRecap = { createdAt: new Date(0).toISOString(), ...recap };
    expect(shouldGenerateRecap(dueState({ latestRecap }), now)).toBe(true);
  });
});

interface Harness {
  service: SessionRecapService;
  ports: SessionRecapPorts;
  stored: Array<{ agentId: string; recap: AgentLatestRecap }>;
  generateCalls: Array<{ agentId: string; cwd: string }>;
  warnings: Array<{ bindings: object; message: string }>;
  infos: Array<{ bindings: object; message: string }>;
  clock: { now: number };
  readCount: { value: number };
  state: {
    viewed: Set<string>;
    agents: RecapAgentSummary[];
    conversation: RecapConversation;
    enabled: boolean;
    providers: ProviderStatus;
    generate: (signal: AbortSignal) => Promise<GeneratedRecapResult | null>;
  };
}

const ANSWER: GeneratedRecapResult = {
  text: "Wiring the recap row. Next, run the tests.",
  provider: "claude",
  model: "haiku",
  modelLabel: "Haiku 5.5",
};

/** The clock of a new harness; a message with a later timestamp counts as new since the start. */
const START_MS = 1_000_000;
/** Moves the clock far enough that the default conversation has been silent for five minutes. */
const PAST_AWAY_MS = RECAP_AWAY_MS + 1_000;

function conversation(lastSeq = 4, at = START_MS + 500): RecapConversation {
  const timestamp = new Date(at).toISOString();
  const rows: Array<{ seq: number; item: AgentTimelineItem; timestamp: string }> = [
    { seq: 1, item: { type: "user_message", text: "build it" }, timestamp },
    { seq: lastSeq, item: { type: "assistant_message", text: "done" }, timestamp },
  ];
  return { epoch: "e1", rows };
}

function agent(overrides: Partial<RecapAgentSummary> = {}): RecapAgentSummary {
  return {
    id: "a1",
    cwd: "/work/a1",
    lifecycle: "idle",
    internal: false,
    background: false,
    archived: false,
    touchedAtMs: null,
    latestRecap: null,
    ...overrides,
  };
}

function storedRecap(overrides: Partial<AgentLatestRecap> = {}): AgentLatestRecap {
  return {
    text: "kept",
    provider: "claude",
    model: "haiku",
    modelLabel: null,
    createdAt: new Date(START_MS).toISOString(),
    afterSeq: 4,
    epoch: "e1",
    ...overrides,
  };
}

function createHarness(overrides: { agents?: RecapAgentSummary[] } = {}): Harness {
  const clock = { now: START_MS };
  const stored: Harness["stored"] = [];
  const generateCalls: Harness["generateCalls"] = [];
  const warnings: Harness["warnings"] = [];
  const infos: Harness["infos"] = [];
  const readCount = { value: 0 };
  const state: Harness["state"] = {
    viewed: new Set(),
    agents: overrides.agents ?? [agent()],
    conversation: conversation(),
    enabled: true,
    providers: "ready",
    generate: async () => ANSWER,
  };
  const ports: SessionRecapPorts = {
    isEnabled: () => state.enabled,
    listAgents: async () => state.agents,
    readConversation: async () => {
      readCount.value += 1;
      return state.conversation;
    },
    wasViewedSinceStart: (agentId) => state.viewed.has(agentId),
    providerStatus: () => state.providers,
    generate: async (input) => {
      generateCalls.push({ agentId: input.agentId, cwd: input.cwd });
      return await state.generate(input.signal);
    },
    store: async (agentId, recap) => {
      stored.push({ agentId, recap });
    },
  };
  const service = new SessionRecapService(
    ports,
    {
      info: (bindings, message) => infos.push({ bindings, message }),
      warn: (bindings, message) => warnings.push({ bindings, message }),
      debug: () => undefined,
    },
    { now: () => clock.now },
  );
  return { service, ports, stored, generateCalls, warnings, infos, clock, state, readCount };
}

describe("SessionRecapService", () => {
  it("stores a recap five minutes after the last agent message, with the model that answered", async () => {
    const h = createHarness();
    h.clock.now += RECAP_AWAY_MS - 1_000;
    await h.service.tick();
    expect(h.stored).toEqual([]);

    h.clock.now += 2_000;
    await h.service.tick();

    expect(h.generateCalls).toEqual([{ agentId: "a1", cwd: "/work/a1" }]);
    expect(h.stored).toHaveLength(1);
    expect(h.stored[0].recap).toMatchObject({
      text: ANSWER.text,
      provider: "claude",
      model: "haiku",
      modelLabel: "Haiku 5.5",
      afterSeq: 4,
      epoch: "e1",
    });
  });

  it("makes a recap whether or not a client has the agent open", async () => {
    const h = createHarness();
    h.state.viewed.add("a1");
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
  });

  it("writes the recap of an agent that finishes its turn after the five minutes", async () => {
    const h = createHarness({ agents: [agent({ lifecycle: "running" })] });
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.generateCalls).toEqual([]);
    h.state.agents = [agent({ lifecycle: "idle" })];
    h.state.conversation = conversation(6, h.clock.now);
    await h.service.tick();
    expect(h.generateCalls).toEqual([]);
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
    expect(h.stored[0].recap.afterSeq).toBe(6);
  });

  it("makes no recap while the switch is off", async () => {
    const h = createHarness();
    h.state.enabled = false;
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.generateCalls).toEqual([]);
  });

  it.each([
    ["internal", { internal: true }],
    ["background", { background: true }],
    ["archived", { archived: true }],
    ["running", { lifecycle: "running" }],
  ] as Array<[string, Partial<RecapAgentSummary>]>)(
    "skips a %s agent",
    async (_name, overrides) => {
      const h = createHarness({ agents: [agent(overrides)] });
      h.clock.now += PAST_AWAY_MS;
      await h.service.tick();
      expect(h.generateCalls).toEqual([]);
    },
  );

  it("makes a recap for a closed agent from its stored rows", async () => {
    const h = createHarness({ agents: [agent({ lifecycle: "closed" })] });
    h.state.viewed.add("a1");
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
  });

  it("does not repeat a recap for the same last message", async () => {
    const h = createHarness();
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    h.state.agents = [agent({ latestRecap: h.stored[0].recap })];
    h.clock.now += 10 * MINUTE;
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
  });

  it("replaces an older recap once the agent wrote a new message and five minutes passed", async () => {
    const old = storedRecap({
      afterSeq: 2,
      createdAt: new Date(START_MS - 20 * MINUTE).toISOString(),
    });
    const h = createHarness({ agents: [agent({ latestRecap: old })] });
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
    expect(h.stored[0].recap.text).toBe(ANSWER.text);
  });

  it("still stores the recap when a client opens the agent during the run", async () => {
    const h = createHarness();
    h.state.generate = async () => {
      h.state.viewed.add("a1");
      return ANSWER;
    };
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
  });

  it("drops a recap when the conversation moved on during generation, and logs why", async () => {
    const h = createHarness();
    h.state.generate = async () => {
      h.state.conversation = conversation(7);
      return ANSWER;
    };
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.stored).toEqual([]);
    expect(h.infos.map((line) => line.message)).toContain(
      "Session recap: discarded, conversation changed",
    );
  });

  it("logs the start and the success of a run with the agent id, provider and time", async () => {
    const h = createHarness();
    h.state.generate = async () => {
      h.clock.now += 2_500;
      return ANSWER;
    };
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.infos).toEqual([
      { bindings: { agentId: "a1" }, message: "Session recap: started" },
      {
        bindings: { agentId: "a1", provider: "claude", model: "haiku", durationMs: 2_500 },
        message: "Session recap: stored",
      },
    ]);
  });

  it("logs the attempts and stores nothing when every provider fails, and does not retry", async () => {
    const h = createHarness();
    h.state.generate = async () => {
      throw new StructuredAgentFallbackError([
        { provider: "antigravity", model: "h", available: true, error: "429" },
        { provider: "claude", model: "haiku", available: true, error: "timeout" },
      ]);
    };
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    await h.service.tick();

    expect(h.stored).toEqual([]);
    expect(h.generateCalls).toHaveLength(1);
    const failure = h.infos.find((line) => line.message.startsWith("Session recap: failed"));
    const bindings = (failure?.bindings ?? {}) as { agentId?: string; attempts?: unknown[] };
    expect(bindings.agentId).toBe("a1");
    expect(bindings.attempts).toHaveLength(2);
  });

  it("tries again after a new agent message", async () => {
    const h = createHarness();
    h.state.generate = async () => {
      throw new Error("down");
    };
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    h.state.generate = async () => ANSWER;
    h.state.conversation = conversation(6, h.clock.now);
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
  });

  it("starts no run while every provider is cooling down, and keeps the agent for later", async () => {
    const h = createHarness();
    h.state.providers = "cooling";
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.generateCalls).toEqual([]);
    expect(h.readCount.value).toBe(0);
    h.state.providers = "ready";
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
  });

  it("stops the tick when a failed run cools the last provider, and recaps the next agent later", async () => {
    const h = createHarness({ agents: [agent({ id: "a1" }), agent({ id: "a2" })] });
    h.state.generate = async () => {
      h.state.providers = "cooling";
      throw new Error("429 quota exhausted");
    };
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.generateCalls.map((call) => call.agentId)).toEqual(["a1"]);

    h.state.providers = "ready";
    h.state.generate = async () => ANSWER;
    await h.service.tick();
    expect(h.stored.map((entry) => entry.agentId)).toEqual(["a2"]);
  });

  it("does not count a run without a candidate provider as an attempt", async () => {
    const h = createHarness();
    h.state.generate = async () => null;
    h.state.providers = "none";
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.generateCalls).toHaveLength(0);

    // The status changed between the check and the run.
    h.state.providers = "ready";
    await h.service.tick();
    expect(h.generateCalls).toHaveLength(1);
    expect(h.infos.map((line) => line.message)).toContain(
      "Session recap: no provider could run, will try again later",
    );
    h.state.generate = async () => ANSWER;
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
  });

  it("makes no new recap for a user message that got no reply", async () => {
    const h = createHarness();
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
    h.state.agents = [agent({ latestRecap: h.stored[0].recap })];
    h.state.conversation = {
      epoch: "e1",
      rows: [
        ...conversation().rows,
        {
          seq: 5,
          item: { type: "user_message", text: "and now?" },
          timestamp: new Date(h.clock.now).toISOString(),
        },
      ],
    };
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.generateCalls).toHaveLength(1);
  });

  it("keeps the recap when only a user message arrived during the run", async () => {
    const h = createHarness();
    h.state.generate = async () => {
      h.state.conversation = {
        epoch: "e1",
        rows: [
          ...conversation().rows,
          {
            seq: 5,
            item: { type: "user_message", text: "wait" },
            timestamp: "2026-12-10T00:00:00Z",
          },
        ],
      };
      return ANSWER;
    };
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
  });

  it("reads an agent with no assistant row once, then again only after the record changes", async () => {
    const h = createHarness({ agents: [agent({ touchedAtMs: START_MS + 10 })] });
    h.state.conversation = {
      epoch: "e1",
      rows: [
        { seq: 1, item: { type: "user_message", text: "hi" }, timestamp: "2026-12-10T00:00:00Z" },
      ],
    };
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    await h.service.tick();
    expect(h.readCount.value).toBe(1);
    h.state.agents = [agent({ touchedAtMs: START_MS + 20 })];
    await h.service.tick();
    expect(h.readCount.value).toBe(2);
  });

  it("reads an untouched agent once, and again when a client views it", async () => {
    const h = createHarness({ agents: [agent({ touchedAtMs: START_MS + 10 })] });
    h.state.conversation = conversation(4, START_MS - MINUTE);
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    await h.service.tick();
    expect(h.readCount.value).toBe(1);
    h.state.viewed.add("a1");
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
  });

  it("does not read the conversation of an agent whose recap is newer than its last change", async () => {
    const recap = storedRecap({ createdAt: new Date(START_MS + RECAP_AWAY_MS).toISOString() });
    const h = createHarness({
      agents: [agent({ latestRecap: recap, touchedAtMs: START_MS + MINUTE })],
    });
    h.state.viewed.add("a1");
    h.clock.now += PAST_AWAY_MS + MINUTE;
    await h.service.tick();
    await h.service.tick();
    expect(h.readCount.value).toBe(0);
  });

  it("does not read the conversation of an agent that did not change since the daemon started", async () => {
    const h = createHarness({ agents: [agent({ touchedAtMs: START_MS - MINUTE })] });
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.readCount.value).toBe(0);
  });

  it("reads an agent with a recap once, then waits until the agent changes", async () => {
    const recap = storedRecap();
    const h = createHarness({
      agents: [agent({ latestRecap: recap, touchedAtMs: START_MS + 10 })],
    });
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    await h.service.tick();
    expect(h.readCount.value).toBe(1);
    expect(h.generateCalls).toEqual([]);
  });

  it("makes no recap for an agent nobody viewed and that wrote nothing since the daemon started", async () => {
    const h = createHarness();
    h.state.conversation = conversation(4, START_MS - MINUTE);
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.generateCalls).toEqual([]);
  });

  it("makes a recap for old content once a client has viewed the agent", async () => {
    const h = createHarness();
    h.state.conversation = conversation(4, START_MS - MINUTE);
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.generateCalls).toEqual([]);
    h.state.viewed.add("a1");
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
  });

  it("makes a recap for a message that arrived after the daemon started", async () => {
    const h = createHarness();
    h.state.conversation = conversation(4, START_MS - MINUTE);
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.generateCalls).toEqual([]);
    h.state.conversation = conversation(6, h.clock.now);
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
  });

  it("logs that the recap could not be stored, not that no provider answered", async () => {
    const h = createHarness();
    h.ports.store = async () => {
      throw new Error("agent is gone");
    };
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.warnings.map((warning) => warning.message)).toEqual([
      "Session recap: could not store the recap",
    ]);
  });

  it("emits no recap event when the agent was archived while its recap was generated", async () => {
    const touchedAt = new Date(START_MS);
    const committed = {
      id: "a1",
      provider: "claude",
      cwd: "/work/a1",
      createdAt: touchedAt.toISOString(),
      updatedAt: touchedAt.toISOString(),
      labels: {},
      metadata: {},
      lastStatus: "idle",
      archivedAt: new Date(START_MS + MINUTE).toISOString(),
    } as StoredAgentRecord;
    const manager = {
      listAgents: () => [{ id: "a1", cwd: "/work/a1", lifecycle: "idle", updatedAt: touchedAt }],
      getAgent: () => ({ id: "a1" }),
      fetchTimeline: async () => ({
        epoch: "e1",
        rows: conversation().rows,
      }),
      setLatestRecap: vi.fn(async () => committed),
    } as unknown as AgentManager;
    const lifecycle = { emit: vi.fn() };
    const realPorts = createSessionRecapPorts({
      agentManager: manager,
      agentStorage: {
        get: async () => ({ ...committed, archivedAt: undefined }),
        listActive: async () => [],
        setLatestRecap: vi.fn(async () => committed),
      },
      readConfig: () => ({ sessionRecap: { enabled: true, providers: {} } }),
      readProviderEntries: () => [],
      lastAgentViewedAtMs: () => null,
      lifecycle,
      logger: { info: () => undefined, warn: () => undefined },
    });
    const clock = { now: START_MS };
    const service = new SessionRecapService(
      { ...realPorts, providerStatus: () => "ready", generate: async () => ANSWER },
      { info: () => undefined, warn: () => undefined, debug: () => undefined },
      { now: () => clock.now },
    );
    clock.now += PAST_AWAY_MS;
    await service.tick();
    expect(manager.setLatestRecap).toHaveBeenCalledTimes(1);
    expect(lifecycle.emit).not.toHaveBeenCalled();
  });

  it("goes on with the next agent when one check throws", async () => {
    const h = createHarness({ agents: [agent({ id: "a1" }), agent({ id: "a2" })] });
    let first = true;
    h.ports.readConversation = async () => {
      if (first) {
        first = false;
        throw new Error("store is busy");
      }
      return h.state.conversation;
    };
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.generateCalls.map((call) => call.agentId)).toEqual(["a2"]);
    expect(h.warnings.map((warning) => warning.message)).toEqual(["Session recap: check failed"]);
  });

  it("does nothing after stop", async () => {
    const h = createHarness();
    h.service.stop();
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.generateCalls).toEqual([]);
  });

  it("starts no further recap once stopped during a tick, and logs the abort", async () => {
    const h = createHarness({ agents: [agent({ id: "a1" }), agent({ id: "a2" })] });
    h.state.generate = async () => {
      h.service.stop();
      return ANSWER;
    };
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.generateCalls.map((call) => call.agentId)).toEqual(["a1"]);
    expect(h.stored).toEqual([]);
    expect(h.infos.map((line) => line.message)).toContain(
      "Session recap: aborted, the daemon is stopping",
    );
  });

  it("checks the switch again before each agent", async () => {
    const h = createHarness({ agents: [agent({ id: "a1" }), agent({ id: "a2" })] });
    h.state.generate = async () => {
      h.state.enabled = false;
      return ANSWER;
    };
    h.clock.now += PAST_AWAY_MS;
    await h.service.tick();
    expect(h.generateCalls.map((call) => call.agentId)).toEqual(["a1"]);
  });
});
