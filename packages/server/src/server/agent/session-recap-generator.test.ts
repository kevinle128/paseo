import { describe, expect, it, vi } from "vitest";
import type { AgentManager } from "./agent-manager.js";
import type { AgentTimelineItem } from "./agent-sdk-types.js";
import {
  RECAP_MAX_CHARS,
  buildRecapPrompt,
  buildRecapTranscript,
  generateSessionRecap,
} from "./session-recap-generator.js";
import { UnsafeRecapProviderError } from "./session-recap-providers.js";

type Behaviour = "answer" | "fail" | "hang";

function createManager(
  behaviours: Record<string, Behaviour>,
  unavailable: string[] = [],
): {
  manager: AgentManager;
  created: Array<{ provider: string; modeId?: string; internal?: boolean; model?: string }>;
  persistFlags: Array<boolean | undefined>;
  closed: string[];
} {
  const created: Array<{ provider: string; modeId?: string; internal?: boolean; model?: string }> =
    [];
  const persistFlags: Array<boolean | undefined> = [];
  const closed: string[] = [];
  const providerById = new Map<string, string>();
  let counter = 0;
  const manager = {
    getProviderAvailability: async (provider: string) => ({
      provider,
      available: !unavailable.includes(provider),
      error: unavailable.includes(provider) ? "not installed" : null,
    }),
    createAgent: async (
      config: { provider: string; modeId?: string; internal?: boolean; model?: string },
      agentId?: string,
      options?: { persistSession?: boolean },
    ) => {
      counter += 1;
      const id = agentId ?? `recap-${counter}`;
      created.push({
        provider: config.provider,
        modeId: config.modeId,
        internal: config.internal,
        model: config.model,
      });
      persistFlags.push(options?.persistSession);
      providerById.set(id, config.provider);
      return { id };
    },
    runAgent: async (id: string) => {
      const behaviour = behaviours[providerById.get(id) ?? ""] ?? "fail";
      if (behaviour === "hang") return await new Promise<never>(() => {});
      if (behaviour === "fail") throw new Error("429 quota exhausted");
      return { finalText: '{"recap":"Wiring the recap row. Next, run the tests."}' };
    },
    closeAgent: async (id: string) => {
      closed.push(id);
    },
    deleteAgentState: async () => {},
  } as unknown as AgentManager;
  return { manager, created, persistFlags, closed };
}

const providers = [
  { provider: "antigravity", model: "gemini-4-hydrogen" },
  { provider: "claude", model: "haiku" },
  { provider: "codex", model: "luna" },
];

describe("generateSessionRecap", () => {
  it("returns null without candidates and starts nothing", async () => {
    const { manager, created } = createManager({});
    const result = await generateSessionRecap({
      manager,
      cwd: "/tmp/project",
      transcript: "[User] hi",
      providers: [],
      signal: new AbortController().signal,
    });
    expect(result).toBeNull();
    expect(created).toEqual([]);
  });

  it("refuses a provider without a safe mode before it starts anything", async () => {
    const { manager, created } = createManager({ opencode: "answer", claude: "answer" });
    await expect(
      generateSessionRecap({
        manager,
        cwd: "/tmp/project",
        transcript: "[User] hi",
        providers: [{ provider: "opencode", model: "any-model" }, ...providers],
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(UnsafeRecapProviderError);
    expect(created).toEqual([]);
  });

  it("reports every failed attempt, including the ones before an answer", async () => {
    const { manager } = createManager({ antigravity: "fail", claude: "answer" });
    const failures: string[] = [];
    await generateSessionRecap({
      manager,
      cwd: "/tmp/project",
      transcript: "[User] hi",
      providers,
      signal: new AbortController().signal,
      onProviderFailure: (provider) => failures.push(provider),
    });
    expect(failures).toEqual(["antigravity"]);
  });

  it("does not report an attempt that stopped because of an abort", async () => {
    const { manager } = createManager({ antigravity: "hang" });
    const controller = new AbortController();
    const failures: string[] = [];
    const run = generateSessionRecap({
      manager,
      cwd: "/tmp/project",
      transcript: "[User] hi",
      providers: [providers[0]],
      signal: controller.signal,
      onProviderFailure: (provider) => failures.push(provider),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    await expect(run).rejects.toThrow();
    expect(failures).toEqual([]);
  });

  it("falls through a failing provider and reports the one that answered", async () => {
    const { manager, created, persistFlags } = createManager({
      antigravity: "fail",
      claude: "answer",
    });
    const result = await generateSessionRecap({
      manager,
      cwd: "/tmp/project",
      transcript: "[User] hi",
      providers,
      signal: new AbortController().signal,
    });
    expect(result).toEqual({
      text: "Wiring the recap row. Next, run the tests.",
      provider: "claude",
      model: "haiku",
    });
    expect(created.map((entry) => entry.provider)).toEqual(["antigravity", "claude"]);
    expect(persistFlags.every((flag) => flag === false)).toBe(true);
  });

  it("runs every attempt in the safe mode and as an internal agent", async () => {
    const { manager, created } = createManager({ antigravity: "answer" });
    await generateSessionRecap({
      manager,
      cwd: "/tmp/project",
      transcript: "[User] hi",
      providers,
      signal: new AbortController().signal,
    });
    expect(created[0]).toMatchObject({
      provider: "antigravity",
      modeId: "default",
      internal: true,
      model: "gemini-4-hydrogen",
    });
  });

  it("cuts a recap that is longer than the limit", async () => {
    const { manager } = createManager({ antigravity: "answer" });
    const longText = "word ".repeat(400);
    (manager as unknown as { runAgent: () => Promise<unknown> }).runAgent = async () => ({
      finalText: JSON.stringify({ recap: longText }),
    });
    const result = await generateSessionRecap({
      manager,
      cwd: "/tmp/project",
      transcript: "[User] hi",
      providers,
      signal: new AbortController().signal,
    });
    expect(result?.text.length).toBeLessThanOrEqual(RECAP_MAX_CHARS);
    expect(result?.text.endsWith("...")).toBe(true);
  });

  it("moves to the next provider when one attempt times out", async () => {
    vi.useFakeTimers();
    try {
      const { manager, closed } = createManager({ antigravity: "hang", claude: "answer" });
      const pending = generateSessionRecap({
        manager,
        cwd: "/tmp/project",
        transcript: "[User] hi",
        providers,
        signal: new AbortController().signal,
        attemptTimeoutMs: 1_000,
      });
      await vi.advanceTimersByTimeAsync(1_000);
      const result = await pending;
      expect(result?.provider).toBe("claude");
      expect(closed.length).toBeGreaterThanOrEqual(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops the whole run and closes the agent when the signal aborts", async () => {
    const { manager, created, closed } = createManager({ antigravity: "hang", claude: "answer" });
    const controller = new AbortController();
    const pending = generateSessionRecap({
      manager,
      cwd: "/tmp/project",
      transcript: "[User] hi",
      providers,
      signal: controller.signal,
    });
    const settled = pending.then(
      () => "resolved",
      () => "rejected",
    );
    await vi.waitFor(() => expect(created).toHaveLength(1));
    controller.abort();
    expect(await settled).toBe("rejected");
    expect(closed).toHaveLength(1);
    expect(created.map((entry) => entry.provider)).toEqual(["antigravity"]);
  });

  it("throws one error naming every attempt when all providers fail", async () => {
    const { manager } = createManager({ antigravity: "fail", claude: "fail", codex: "fail" });
    await expect(
      generateSessionRecap({
        manager,
        cwd: "/tmp/project",
        transcript: "[User] hi",
        providers,
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(/all providers/);
  });
});

describe("recap prompt", () => {
  it("cuts long entries and keeps only the newest ones", () => {
    const items: AgentTimelineItem[] = Array.from({ length: 40 }, (_, index) => ({
      type: "user_message" as const,
      text: index === 39 ? "x".repeat(5_000) : `message ${index}`,
    }));
    const transcript = buildRecapTranscript(items);
    const lines = transcript.split("\n");
    expect(lines).toHaveLength(30);
    expect(lines[0]).toBe("[User] message 10");
    expect(lines[29].length).toBeLessThan(1_100);
  });

  it("puts the transcript between data markers and asks for the conversation language", () => {
    const prompt = buildRecapPrompt("[User] hello");
    expect(prompt).toContain("<<<CONVERSATION\n[User] hello\nCONVERSATION>>>");
    expect(prompt).toContain("language the person uses");
  });
});
