import { describe, expect, it, vi } from "vitest";
import type { AgentLatestRecap } from "@getpaseo/protocol/messages";
import { StructuredAgentFallbackError } from "./agent/agent-response-loop.js";
import type { AgentTimelineItem } from "./agent/agent-sdk-types.js";
import {
  RECAP_AWAY_MS,
  SessionRecapService,
  shouldGenerateRecap,
  type GeneratedRecapResult,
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
    viewed: false,
    lastViewedAtMs: 0,
    lastConversationSeq: 10,
    hasAssistantRow: true,
    activeSinceStart: true,
    epoch: "e1",
    latestRecap: null,
    ...overrides,
  };
}

describe("shouldGenerateRecap", () => {
  const now = RECAP_AWAY_MS + 1;

  it("is due for an idle, unviewed agent away long enough", () => {
    expect(shouldGenerateRecap(dueState(), now)).toBe(true);
  });

  it.each([
    ["the feature is off", { enabled: false }],
    ["the agent is internal", { internal: true }],
    ["the agent is a background agent", { background: true }],
    ["the agent is archived", { archived: true }],
    ["the agent is running", { lifecycle: "running" }],
    ["a client views the agent", { viewed: true }],
    ["the agent was viewed under five minutes ago", { lastViewedAtMs: 2 * MINUTE }],
    ["there is no assistant row", { hasAssistantRow: false }],
    ["there is no conversation row", { lastConversationSeq: null }],
    [
      "nobody viewed it and it got no new content since the daemon started",
      { activeSinceStart: false },
    ],
  ] as Array<[string, Partial<RecapAgentState>]>)("is not due when %s", (_name, overrides) => {
    expect(shouldGenerateRecap(dueState(overrides), now)).toBe(false);
  });

  it("is not due when the stored recap covers the same last row", () => {
    const latestRecap = { createdAt: new Date(0).toISOString(), afterSeq: 10, epoch: "e1" };
    expect(shouldGenerateRecap(dueState({ latestRecap, lastViewedAtMs: 1 }), now)).toBe(false);
  });

  it("is due when the last row changed since the stored recap", () => {
    const latestRecap = { createdAt: new Date(0).toISOString(), afterSeq: 8, epoch: "e1" };
    expect(shouldGenerateRecap(dueState({ latestRecap, lastViewedAtMs: 1 }), now)).toBe(true);
  });

  it("is due after a rewind lowered the last seq", () => {
    const latestRecap = { createdAt: new Date(0).toISOString(), afterSeq: 30, epoch: "e1" };
    expect(shouldGenerateRecap(dueState({ latestRecap, lastViewedAtMs: 1 }), now)).toBe(true);
  });

  it("is due when the timeline epoch changed", () => {
    const latestRecap = { createdAt: new Date(0).toISOString(), afterSeq: 10, epoch: "e0" };
    expect(shouldGenerateRecap(dueState({ latestRecap, lastViewedAtMs: 1 }), now)).toBe(true);
  });

  it("waits for the next view once a recap exists for this away period", () => {
    const latestRecap = {
      createdAt: new Date(now - MINUTE).toISOString(),
      afterSeq: 8,
      epoch: "e1",
    };
    expect(shouldGenerateRecap(dueState({ latestRecap, lastViewedAtMs: 100 }), now)).toBe(false);
  });
});

interface Harness {
  service: SessionRecapService;
  ports: SessionRecapPorts;
  stored: Array<{ agentId: string; recap: AgentLatestRecap }>;
  generateCalls: Array<{ agentId: string; cwd: string }>;
  warnings: Array<{ bindings: object; message: string }>;
  clock: { now: number };
  readCount: { value: number };
  state: {
    viewed: Set<string>;
    /** Views that began and ended between two checks. */
    pastViews: Map<string, number>;
    agents: RecapAgentSummary[];
    conversation: RecapConversation;
    enabled: boolean;
    generate: (signal: AbortSignal) => Promise<GeneratedRecapResult | null>;
  };
}

const ANSWER: GeneratedRecapResult = {
  text: "Wiring the recap row. Next, run the tests.",
  provider: "claude",
  model: "haiku",
  modelLabel: "Haiku 5.5",
};

/** The clock of a new harness; content with a later timestamp counts as new since the start. */
const START_MS = 1_000_000;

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
    latestRecap: null,
    ...overrides,
  };
}

function createHarness(overrides: { agents?: RecapAgentSummary[] } = {}): Harness {
  const clock = { now: START_MS };
  const stored: Harness["stored"] = [];
  const generateCalls: Harness["generateCalls"] = [];
  const warnings: Harness["warnings"] = [];
  const readCount = { value: 0 };
  const state: Harness["state"] = {
    viewed: new Set(),
    pastViews: new Map(),
    agents: overrides.agents ?? [agent()],
    conversation: conversation(),
    enabled: true,
    generate: async () => ANSWER,
  };
  const ports: SessionRecapPorts = {
    isEnabled: () => state.enabled,
    listAgents: async () => state.agents,
    readConversation: async () => {
      readCount.value += 1;
      return state.conversation;
    },
    isViewed: (agentId) => state.viewed.has(agentId),
    lastViewedAtMs: (agentId) =>
      state.viewed.has(agentId) ? clock.now : (state.pastViews.get(agentId) ?? null),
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
    { warn: (bindings, message) => warnings.push({ bindings, message }) },
    { now: () => clock.now, viewPollMs: 5 },
  );
  return { service, ports, stored, generateCalls, warnings, clock, state, readCount };
}

describe("SessionRecapService", () => {
  it("stores a recap after the away period, with the model that answered", async () => {
    const h = createHarness();
    await h.service.tick();
    expect(h.stored).toEqual([]);

    h.clock.now += RECAP_AWAY_MS + 1;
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

  it("makes no recap while a client keeps viewing the agent", async () => {
    const h = createHarness();
    h.state.viewed.add("a1");
    for (let minute = 0; minute < 8; minute += 1) {
      h.clock.now += MINUTE;
      await h.service.tick();
    }
    expect(h.stored).toEqual([]);
  });

  it("counts the away time from the last view", async () => {
    const h = createHarness();
    h.state.viewed.add("a1");
    await h.service.tick();
    h.state.viewed.delete("a1");
    h.clock.now += 4 * MINUTE;
    await h.service.tick();
    expect(h.stored).toEqual([]);
    h.clock.now += 2 * MINUTE;
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
  });

  it("makes no recap while the switch is off", async () => {
    const h = createHarness();
    h.state.enabled = false;
    h.clock.now += RECAP_AWAY_MS + 1;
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
      h.clock.now += RECAP_AWAY_MS + 1;
      await h.service.tick();
      expect(h.generateCalls).toEqual([]);
    },
  );

  it("writes the recap of an agent that finishes its turn while the user is away", async () => {
    const h = createHarness({ agents: [agent({ lifecycle: "running" })] });
    h.clock.now += RECAP_AWAY_MS + 1;
    await h.service.tick();
    expect(h.generateCalls).toEqual([]);
    h.state.agents = [agent({ lifecycle: "idle" })];
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
  });

  it("does not repeat a recap for the same content", async () => {
    const h = createHarness();
    h.clock.now += RECAP_AWAY_MS + 1;
    await h.service.tick();
    h.state.agents = [agent({ latestRecap: h.stored[0].recap })];
    h.clock.now += 10 * MINUTE;
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
  });

  it("replaces an older recap once new content exists and the user has looked since", async () => {
    const old: AgentLatestRecap = {
      text: "old",
      provider: "claude",
      model: "haiku",
      modelLabel: "Haiku 5.5",
      createdAt: new Date(1_000_000 - 20 * MINUTE).toISOString(),
      afterSeq: 2,
      epoch: "e1",
    };
    const h = createHarness({ agents: [agent({ latestRecap: old })] });
    h.clock.now += RECAP_AWAY_MS + 1;
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
    expect(h.stored[0].recap.text).toBe(ANSWER.text);
  });

  it("restarts the away clock when the daemon starts, so a stored recap survives a restart", async () => {
    const recap: AgentLatestRecap = {
      text: "kept",
      provider: "claude",
      model: "haiku",
      modelLabel: null,
      createdAt: new Date(0).toISOString(),
      afterSeq: 4,
      epoch: "e1",
    };
    const h = createHarness({ agents: [agent({ latestRecap: recap })] });
    h.clock.now += 30 * MINUTE;
    await h.service.tick();
    expect(h.generateCalls).toEqual([]);
  });

  it("cancels the run and stores nothing when a client opens the agent", async () => {
    const h = createHarness();
    let seenAbort = false;
    h.state.generate = (signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          seenAbort = true;
          reject(new Error("aborted"));
        });
      });
    h.clock.now += RECAP_AWAY_MS + 1;
    const tick = h.service.tick();
    await vi.waitFor(() => expect(h.generateCalls).toHaveLength(1));
    h.state.viewed.add("a1");
    await tick;

    expect(seenAbort).toBe(true);
    expect(h.stored).toEqual([]);
    expect(h.warnings).toEqual([]);
  });

  it("drops a recap when the conversation moved on during generation", async () => {
    const h = createHarness();
    h.state.generate = async () => {
      h.state.conversation = conversation(7);
      return ANSWER;
    };
    h.clock.now += RECAP_AWAY_MS + 1;
    await h.service.tick();
    expect(h.stored).toEqual([]);
  });

  it("logs one warning and stores nothing when every provider fails, and does not retry", async () => {
    const h = createHarness();
    h.state.generate = async () => {
      throw new StructuredAgentFallbackError([
        { provider: "antigravity", model: "h", available: true, error: "429" },
        { provider: "claude", model: "haiku", available: true, error: "timeout" },
      ]);
    };
    h.clock.now += RECAP_AWAY_MS + 1;
    await h.service.tick();
    await h.service.tick();

    expect(h.stored).toEqual([]);
    expect(h.warnings).toHaveLength(1);
    expect(h.generateCalls).toHaveLength(1);
    expect((h.warnings[0].bindings as { attempts: unknown[] }).attempts).toHaveLength(2);
  });

  it("does nothing and does not retry when there is no candidate provider", async () => {
    const h = createHarness();
    h.state.generate = async () => null;
    h.clock.now += RECAP_AWAY_MS + 1;
    await h.service.tick();
    await h.service.tick();
    expect(h.stored).toEqual([]);
    expect(h.generateCalls).toHaveLength(1);
  });

  it("tries again after the user views the agent and leaves", async () => {
    const h = createHarness();
    h.state.generate = async () => null;
    h.clock.now += RECAP_AWAY_MS + 1;
    await h.service.tick();
    h.state.viewed.add("a1");
    await h.service.tick();
    h.state.viewed.delete("a1");
    h.state.generate = async () => ANSWER;
    h.clock.now += RECAP_AWAY_MS + 1;
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
  });

  it("does not read the conversation of an agent whose recap already covers this away period", async () => {
    const recap: AgentLatestRecap = {
      text: "kept",
      provider: "claude",
      model: "haiku",
      modelLabel: null,
      createdAt: new Date(START_MS + RECAP_AWAY_MS).toISOString(),
      afterSeq: 4,
      epoch: "e1",
    };
    const h = createHarness({ agents: [agent({ latestRecap: recap })] });
    h.clock.now += RECAP_AWAY_MS + MINUTE;
    await h.service.tick();
    await h.service.tick();
    expect(h.readCount.value).toBe(0);
  });

  it("makes no recap for an agent nobody viewed and that has no new content since the daemon started", async () => {
    const h = createHarness();
    h.state.conversation = conversation(4, START_MS - MINUTE);
    h.clock.now += RECAP_AWAY_MS + 1;
    await h.service.tick();
    expect(h.generateCalls).toEqual([]);
  });

  it("makes a recap for old content once a client has viewed the agent and left", async () => {
    const h = createHarness();
    h.state.conversation = conversation(4, START_MS - MINUTE);
    h.state.viewed.add("a1");
    await h.service.tick();
    h.state.viewed.delete("a1");
    h.clock.now += RECAP_AWAY_MS + 1;
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
  });

  it("makes a recap for content that arrived after the daemon started", async () => {
    const h = createHarness();
    h.state.conversation = conversation(4, START_MS - MINUTE);
    h.clock.now += RECAP_AWAY_MS + 1;
    await h.service.tick();
    expect(h.generateCalls).toEqual([]);
    h.state.conversation = conversation(6, START_MS + MINUTE);
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
  });

  it("counts a short view that began and ended between two checks", async () => {
    const h = createHarness();
    await h.service.tick();
    h.clock.now += 4 * MINUTE;
    h.state.pastViews.set("a1", h.clock.now - 10_000);
    h.clock.now += 2 * MINUTE;
    await h.service.tick();
    expect(h.generateCalls).toEqual([]);

    h.clock.now += 4 * MINUTE;
    await h.service.tick();
    expect(h.stored).toHaveLength(1);
  });

  it("logs that the recap could not be stored, not that no provider answered", async () => {
    const h = createHarness();
    h.ports.store = async () => {
      throw new Error("agent is gone");
    };
    h.clock.now += RECAP_AWAY_MS + 1;
    await h.service.tick();
    expect(h.warnings.map((warning) => warning.message)).toEqual([
      "Session recap: could not store the recap",
    ]);
  });

  it("forgets agents that left the list, so they start a new away period when they come back", async () => {
    const h = createHarness();
    h.state.viewed.add("a1");
    await h.service.tick();
    h.state.viewed.delete("a1");
    h.state.agents = [];
    await h.service.tick();
    h.state.agents = [agent()];
    h.state.conversation = conversation(4, START_MS - MINUTE);
    h.clock.now += RECAP_AWAY_MS + 1;
    await h.service.tick();
    expect(h.generateCalls).toEqual([]);
  });

  it("is due five minutes after the last activity of a client that stays focused on the agent", async () => {
    const h = createHarness();
    const activityAt = h.clock.now;
    // The client keeps the agent open and sends heartbeats, but the person stopped at activityAt.
    h.ports.isViewed = () => h.clock.now - activityAt <= RECAP_AWAY_MS;
    h.ports.lastViewedAtMs = () => activityAt;
    for (let elapsed = 15_000; elapsed <= RECAP_AWAY_MS; elapsed += 15_000) {
      h.clock.now = activityAt + elapsed;
      await h.service.tick();
    }
    expect(h.generateCalls).toEqual([]);

    h.clock.now = activityAt + RECAP_AWAY_MS + 1;
    await h.service.tick();
    expect(h.generateCalls).toHaveLength(1);
  });

  it("does nothing after stop", async () => {
    const h = createHarness();
    h.service.stop();
    h.clock.now += RECAP_AWAY_MS + 1;
    await h.service.tick();
    expect(h.generateCalls).toEqual([]);
  });

  it("starts no further recap once stopped during a tick", async () => {
    const h = createHarness({ agents: [agent({ id: "a1" }), agent({ id: "a2" })] });
    h.state.generate = async () => {
      h.service.stop();
      return ANSWER;
    };
    h.clock.now += RECAP_AWAY_MS + 1;
    await h.service.tick();
    expect(h.generateCalls.map((call) => call.agentId)).toEqual(["a1"]);
  });

  it("checks the switch again before each agent", async () => {
    const h = createHarness({ agents: [agent({ id: "a1" }), agent({ id: "a2" })] });
    h.state.generate = async () => {
      h.state.enabled = false;
      return ANSWER;
    };
    h.clock.now += RECAP_AWAY_MS + 1;
    await h.service.tick();
    expect(h.generateCalls.map((call) => call.agentId)).toEqual(["a1"]);
  });
});
