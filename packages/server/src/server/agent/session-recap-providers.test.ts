import { describe, expect, it } from "vitest";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import type { AgentModelDefinition, ProviderSnapshotEntry } from "./agent-sdk-types.js";
import {
  RECAP_PROVIDER_COOLDOWN_MS,
  RecapProviderCooldown,
  UnsafeRecapProviderError,
  ensureDefaultRecapModels,
  resolveSessionRecapProviders,
  withInternalSafeMode,
  type RecapConfigWriter,
} from "./session-recap-providers.js";

describe("withInternalSafeMode", () => {
  it.each([
    ["claude", "plan"],
    ["codex", "read-only"],
    ["antigravity", "default"],
  ])("runs %s in %s mode", (provider, modeId) => {
    expect(withInternalSafeMode({ provider, cwd: "/work", title: "Session recap" })).toEqual({
      provider,
      cwd: "/work",
      title: "Session recap",
      modeId,
    });
  });

  it("replaces a mode that the config already carries", () => {
    expect(
      withInternalSafeMode({ provider: "claude", cwd: "/work", modeId: "bypassPermissions" })
        .modeId,
    ).toBe("plan");
  });

  it("refuses a provider without a known safe mode", () => {
    expect(() => withInternalSafeMode({ provider: "opencode", cwd: "/work" })).toThrow(
      UnsafeRecapProviderError,
    );
  });
});

function model(id: string, label: string, thinking: string[] = []): AgentModelDefinition {
  return {
    provider: "any",
    id,
    label,
    thinkingOptions: thinking.map((thinkingId) => ({ id: thinkingId, label: thinkingId })),
    defaultThinkingOptionId: thinking[0],
  };
}

function entry(
  provider: string,
  label: string,
  models: AgentModelDefinition[],
  enabled = true,
): ProviderSnapshotEntry {
  return { provider, label, status: "ready", enabled, models };
}

const claude = entry("claude", "Claude", [
  model("claude-sonnet-5-5", "Sonnet 5.5"),
  model("claude-haiku-5-5", "Haiku 5.5"),
  model("claude-haiku-4-5", "Haiku 4.5"),
]);
const codex = entry("codex", "Codex", [
  model("gpt-6.2-sol", "GPT-6.2-Sol", ["medium", "low"]),
  model("gpt-6-luna", "GPT-6-Luna", ["medium", "low"]),
]);
const antigravity = entry("antigravity", "Antigravity", [
  model("gemini-4-pro", "Gemini 4 Pro", ["high"]),
  model("gemini-4-hydrogen", "Gemini 4 Hydrogen", ["high", "low"]),
]);

function fakeConfig(initial: MutableDaemonConfig["sessionRecap"]) {
  let current = { sessionRecap: initial } as MutableDaemonConfig;
  const writes: Array<NonNullable<MutableDaemonConfig["sessionRecap"]>["providers"]> = [];
  const writer: RecapConfigWriter = {
    get: () => current,
    async patch(partial) {
      const patch = partial(current);
      if (!("sessionRecap" in patch) || !patch.sessionRecap) return;
      writes.push(patch.sessionRecap.providers);
      current = {
        ...current,
        sessionRecap: {
          ...current.sessionRecap,
          providers: { ...current.sessionRecap?.providers, ...patch.sessionRecap.providers },
        },
      };
    },
  };
  return { writer, writes, stored: () => current.sessionRecap?.providers };
}

describe("ensureDefaultRecapModels", () => {
  it("writes Haiku, Luna and Hydrogen for the three providers when nothing is stored", async () => {
    const config = fakeConfig(undefined);

    await ensureDefaultRecapModels({
      config: config.writer,
      entries: [claude, codex, antigravity],
    });

    expect(config.stored()).toEqual({
      claude: { model: "claude-haiku-5-5" },
      codex: { model: "gpt-6-luna", thinkingOptionId: "low" },
      antigravity: { model: "gemini-4-hydrogen", thinkingOptionId: "low" },
    });
  });

  it("writes only once for the same snapshot", async () => {
    const config = fakeConfig(undefined);
    const entries = [claude, codex, antigravity];

    await ensureDefaultRecapModels({ config: config.writer, entries });
    await ensureDefaultRecapModels({ config: config.writer, entries });

    expect(config.writes).toHaveLength(1);
  });

  it("keeps a stored Not used choice and a stored model", async () => {
    const config = fakeConfig({
      providers: { claude: { model: null }, codex: { model: "gpt-6.2-sol" } },
    });

    await ensureDefaultRecapModels({
      config: config.writer,
      entries: [claude, codex, antigravity],
    });

    expect(config.stored()).toEqual({
      claude: { model: null },
      codex: { model: "gpt-6.2-sol" },
      antigravity: { model: "gemini-4-hydrogen", thinkingOptionId: "low" },
    });
  });

  it("does not write for a disabled provider, one without the default model, or one without models", async () => {
    const config = fakeConfig(undefined);

    await ensureDefaultRecapModels({
      config: config.writer,
      entries: [
        { ...claude, enabled: false },
        entry("codex", "Codex", [model("gpt-6.2-sol", "GPT-6.2-Sol")]),
        { provider: "antigravity", label: "Antigravity", status: "loading", enabled: true },
        entry("opencode", "OpenCode", [model("haiku-like", "Haiku")]),
      ],
    });

    expect(config.writes).toEqual([]);
  });

  it("writes the default after a provider is disabled and enabled again, without touching the user's choice", async () => {
    const config = fakeConfig(undefined);
    await ensureDefaultRecapModels({ config: config.writer, entries: [claude] });
    await config.writer.patch(() => ({
      sessionRecap: { providers: { claude: { model: "claude-sonnet-5-5" } } },
    }));

    await ensureDefaultRecapModels({
      config: config.writer,
      entries: [{ ...claude, enabled: false }],
    });
    await ensureDefaultRecapModels({ config: config.writer, entries: [claude] });

    expect(config.stored()).toEqual({ claude: { model: "claude-sonnet-5-5" } });
  });
});

describe("resolveSessionRecapProviders", () => {
  const entries = [codex, claude, antigravity];

  it("orders enabled providers with a stored model by label, A to Z", () => {
    expect(
      resolveSessionRecapProviders({
        entries,
        config: {
          sessionRecap: {
            providers: {
              codex: { model: "gpt-6-luna", thinkingOptionId: "low" },
              claude: { model: "claude-haiku-5-5" },
              antigravity: { model: "gemini-4-hydrogen", thinkingOptionId: "low" },
            },
          },
        },
      }),
    ).toEqual([
      { provider: "antigravity", model: "gemini-4-hydrogen", thinkingOptionId: "low" },
      { provider: "claude", model: "claude-haiku-5-5" },
      { provider: "codex", model: "gpt-6-luna", thinkingOptionId: "low" },
    ]);
  });

  it("skips Not used, providers with nothing stored, and disabled providers", () => {
    expect(
      resolveSessionRecapProviders({
        entries: [codex, { ...claude, enabled: false }, antigravity],
        config: {
          sessionRecap: {
            providers: { claude: { model: "claude-haiku-5-5" }, codex: { model: null } },
          },
        },
      }),
    ).toEqual([]);
  });

  it("skips an enabled provider with a stored model that has no safe mode", () => {
    expect(
      resolveSessionRecapProviders({
        entries: [entry("opencode", "OpenCode", [model("any-model", "Any")]), claude],
        config: {
          sessionRecap: {
            providers: { opencode: { model: "any-model" }, claude: { model: "claude-haiku-5-5" } },
          },
        },
      }),
    ).toEqual([{ provider: "claude", model: "claude-haiku-5-5" }]);
  });

  it("has no candidates when the recap config is absent", () => {
    expect(resolveSessionRecapProviders({ entries, config: {} })).toEqual([]);
  });
});

describe("RecapProviderCooldown", () => {
  it("leaves a provider out for thirty minutes after a failure, and only that provider", () => {
    let now = 1_000;
    const cooldown = new RecapProviderCooldown(() => now);
    expect(cooldown.isCoolingDown("antigravity")).toBe(false);
    cooldown.start("antigravity");
    expect(cooldown.isCoolingDown("antigravity")).toBe(true);
    expect(cooldown.isCoolingDown("claude")).toBe(false);
    now += RECAP_PROVIDER_COOLDOWN_MS - 1;
    expect(cooldown.isCoolingDown("antigravity")).toBe(true);
    now += 1;
    expect(cooldown.isCoolingDown("antigravity")).toBe(false);
  });
});
