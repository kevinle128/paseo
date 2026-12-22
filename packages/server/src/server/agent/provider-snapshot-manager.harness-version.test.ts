import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { BUILTIN_PROVIDER_IDS } from "@getpaseo/protocol/provider-manifest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { isPlatform } from "../../test-utils/platform.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import type { AgentClient, AgentProvider, ProviderSnapshotEntry } from "./agent-sdk-types.js";
import type { ProviderRefreshTimers } from "./provider-refresh-schedule.js";
import { ProviderSnapshotManager } from "./provider-snapshot-manager.js";
import { ClaudeAgentClient } from "./providers/claude/agent.js";
import { CodexAppServerAgentClient } from "./providers/codex-app-server-agent.js";

const INSPECT_CACHE_MS = 30_000;

interface HarnessState {
  /** The version `--version` reports; undefined reports an installed harness without one. */
  version: string | undefined;
  models: string[];
  fetchCalls: number;
  inspectCalls: number;
  availabilityCalls: number;
  /** Makes the availability check report an error instead of an answer. */
  availabilityFails?: boolean;
  failure?: Error;
  incomplete?: boolean;
  available: boolean;
}

function createState(overrides: Partial<HarnessState> = {}): HarnessState {
  return {
    version: "2.1.354",
    models: ["model-a"],
    fetchCalls: 0,
    inspectCalls: 0,
    availabilityCalls: 0,
    available: true,
    ...overrides,
  };
}

function createHarnessClient(
  provider: AgentProvider,
  state: HarnessState,
  options: { followsVersion?: boolean } = {},
): AgentClient {
  return {
    provider,
    capabilities: {
      supportsStreaming: false,
      supportsSessionPersistence: false,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: false,
    },
    catalogRefresh: "on_demand",
    catalogFollowsHarnessVersion: options.followsVersion ?? true,
    installation: {
      inspect: async () => {
        state.inspectCalls += 1;
        return state.version
          ? { status: "installed", version: state.version }
          : { status: "installed" };
      },
    },
    async createSession() {
      throw new Error("not implemented");
    },
    async resumeSession() {
      throw new Error("not implemented");
    },
    async getCatalogCacheKey() {
      return "host";
    },
    async getCatalogBinaryFingerprint() {
      return state.version ? `binary:${state.version}` : undefined;
    },
    async isAvailable() {
      return state.available;
    },
    async checkAvailability() {
      state.availabilityCalls += 1;
      if (state.availabilityFails) return { status: "error", message: "availability check failed" };
      return state.available ? { status: "available" } : { status: "unavailable" };
    },
    async fetchCatalog() {
      state.fetchCalls += 1;
      if (state.failure) throw state.failure;
      const models = state.models.map((id) => ({ provider, id, label: id }));
      return state.incomplete ? { models, modes: [], incomplete: true } : { models, modes: [] };
    },
  };
}

const tempDirs: string[] = [];

async function createCachePath(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "paseo-harness-version-"));
  tempDirs.push(dir);
  return path.join(dir, "cache", "provider-catalogs.json");
}

function createManager(options: {
  provider: AgentProvider;
  state: HarnessState;
  cachePath: string;
  followsVersion?: boolean;
}): ProviderSnapshotManager {
  return new ProviderSnapshotManager({
    logger: createTestLogger(),
    providerOverrides: Object.fromEntries(
      BUILTIN_PROVIDER_IDS.filter((id) => id !== options.provider).map((id) => [
        id,
        { enabled: false },
      ]),
    ),
    extraClients: {
      [options.provider]: createHarnessClient(options.provider, options.state, {
        followsVersion: options.followsVersion,
      }),
    },
    catalogCachePath: options.cachePath,
  });
}

interface SavedEntry {
  fetchedAt: string;
  binaryFingerprint?: string;
  catalog: { models: Array<{ id: string }> };
}

async function readSavedEntries(cachePath: string, provider: AgentProvider): Promise<SavedEntry[]> {
  const file = JSON.parse(await readFile(cachePath, "utf8")) as {
    entries: Record<string, Record<string, SavedEntry>>;
  };
  return Object.values(file.entries[provider] ?? {});
}

function modelIds(entry: ProviderSnapshotEntry): string[] {
  return (entry.models ?? []).map((model) => model.id);
}

function advancePastInspectCache(): void {
  vi.setSystemTime(Date.now() + INSPECT_CACHE_MS + 1_000);
}

async function settle(): Promise<void> {
  for (let tick = 0; tick < 5; tick += 1) await new Promise((resolve) => setImmediate(resolve));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-22T00:00:00.000Z"));
});

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe.each(["claude", "codex"] as const)(
  "%s catalogue follows the harness version",
  (provider) => {
    test("saves the list with the harness version and reuses it after a restart", async () => {
      const cachePath = await createCachePath();
      const state = createState();

      const first = createManager({ provider, state, cachePath });
      try {
        expect(modelIds(await first.getProvider({ provider, wait: true }))).toEqual(["model-a"]);
      } finally {
        await first.shutdown();
      }
      expect(state.fetchCalls).toBe(1);
      expect(await readSavedEntries(cachePath, provider)).toEqual([
        expect.objectContaining({ binaryFingerprint: "version:2.1.354" }),
      ]);

      state.models = ["model-b"];
      const second = createManager({ provider, state, cachePath });
      try {
        expect(modelIds(await second.getProvider({ provider, wait: true }))).toEqual(["model-a"]);
      } finally {
        await second.shutdown();
      }
      expect(state.fetchCalls).toBe(1);
    });

    test("a restart under a new harness version asks the harness again and saves the new list", async () => {
      const cachePath = await createCachePath();
      const state = createState();
      const first = createManager({ provider, state, cachePath });
      try {
        await first.getProvider({ provider, wait: true });
      } finally {
        await first.shutdown();
      }

      state.version = "2.1.355";
      state.models = ["model-a", "model-new"];
      const second = createManager({ provider, state, cachePath });
      try {
        expect(modelIds(await second.getProvider({ provider, wait: true }))).toEqual([
          "model-a",
          "model-new",
        ]);
      } finally {
        await second.shutdown();
      }
      expect(state.fetchCalls).toBe(2);
      expect(await readSavedEntries(cachePath, provider)).toEqual([
        expect.objectContaining({ binaryFingerprint: "version:2.1.355" }),
      ]);
    });

    test("a running daemon asks the harness once after the version changes, however many reads follow", async () => {
      const state = createState();
      const manager = createManager({ provider, state, cachePath: await createCachePath() });
      try {
        await manager.getProvider({ provider, wait: true });
        expect(state).toMatchObject({ fetchCalls: 1, inspectCalls: 1 });

        state.version = "2.1.355";
        state.models = ["model-a", "model-new"];
        advancePastInspectCache();
        for (let read = 0; read < 5; read += 1) manager.getSnapshot();
        await vi.waitFor(async () => {
          expect(modelIds(await manager.getProvider({ provider }))).toEqual([
            "model-a",
            "model-new",
          ]);
        });
        expect(state).toMatchObject({ fetchCalls: 2, inspectCalls: 2 });

        advancePastInspectCache();
        manager.getSnapshot();
        await vi.waitFor(() => expect(state.inspectCalls).toBe(3));
        await settle();
        expect(state.fetchCalls).toBe(2);
      } finally {
        await manager.shutdown();
      }
    });

    test("a catalogue loaded from the saved list follows later version changes and not its own version", async () => {
      const cachePath = await createCachePath();
      const state = createState();
      const first = createManager({ provider, state, cachePath });
      try {
        await first.getProvider({ provider, wait: true });
      } finally {
        await first.shutdown();
      }

      const manager = createManager({ provider, state, cachePath });
      try {
        await manager.getProvider({ provider, wait: true });
        expect(state.fetchCalls).toBe(1);

        advancePastInspectCache();
        manager.getSnapshot();
        await vi.waitFor(() => expect(state.inspectCalls).toBeGreaterThanOrEqual(2));
        await settle();
        expect(state.fetchCalls).toBe(1);

        state.version = "2.1.355";
        state.models = ["model-new"];
        advancePastInspectCache();
        manager.getSnapshot();
        await vi.waitFor(() => expect(state.fetchCalls).toBe(2));

        await manager.refreshSettingsSnapshot({ providers: [provider] });
        const callsAfterRefresh = state.fetchCalls;
        advancePastInspectCache();
        manager.getSnapshot();
        await settle();
        expect(state.fetchCalls).toBe(callsAfterRefresh);
      } finally {
        await manager.shutdown();
      }
    });

    test("a harness that reports no version keeps its saved list until refresh", async () => {
      const state = createState({ version: undefined });
      const manager = createManager({ provider, state, cachePath: await createCachePath() });
      try {
        await manager.getProvider({ provider, wait: true });
        advancePastInspectCache();
        manager.getSnapshot();
        await settle();
        expect(state.fetchCalls).toBe(1);

        state.models = ["model-new"];
        await manager.refreshSettingsSnapshot({ providers: [provider] });
        expect(modelIds(await manager.getProvider({ provider }))).toEqual(["model-new"]);
      } finally {
        await manager.shutdown();
      }
    });

    test("refresh asks the harness even when the version matches and overwrites the saved list", async () => {
      const cachePath = await createCachePath();
      const state = createState();
      const manager = createManager({ provider, state, cachePath });
      try {
        await manager.getProvider({ provider, wait: true });
        const [saved] = await (async () => {
          await manager.shutdown();
          return readSavedEntries(cachePath, provider);
        })();
        const restarted = createManager({ provider, state, cachePath });
        try {
          await restarted.getProvider({ provider, wait: true });
          expect(state.fetchCalls).toBe(1);

          vi.setSystemTime(Date.now() + 5_000);
          state.models = ["model-refreshed"];
          await restarted.refreshSettingsSnapshot({ providers: [provider] });
          expect(state.fetchCalls).toBe(2);
          expect(modelIds(await restarted.getProvider({ provider }))).toEqual(["model-refreshed"]);
        } finally {
          await restarted.shutdown();
        }
        const [overwritten] = await readSavedEntries(cachePath, provider);
        expect(overwritten?.catalog.models.map((model) => model.id)).toEqual(["model-refreshed"]);
        expect(overwritten?.fetchedAt).not.toBe(saved?.fetchedAt);
      } finally {
        await manager.shutdown();
      }
    });

    test("a harness failure after a version change keeps the saved list and leaves the saved entry alone", async () => {
      const cachePath = await createCachePath();
      const state = createState();
      const first = createManager({ provider, state, cachePath });
      try {
        await first.getProvider({ provider, wait: true });
      } finally {
        await first.shutdown();
      }
      const savedBefore = await readFile(cachePath, "utf8");

      state.version = "2.1.355";
      state.failure = new Error("harness is offline");
      const second = createManager({ provider, state, cachePath });
      try {
        expect(await second.getProvider({ provider, wait: true })).toMatchObject({
          status: "ready",
          models: [expect.objectContaining({ id: "model-a" })],
        });
      } finally {
        await second.shutdown();
      }
      expect(state.fetchCalls).toBe(2);
      expect(await readFile(cachePath, "utf8")).toBe(savedBefore);
    });

    test.each([
      {
        name: "a failing fetch",
        fail: (state: HarnessState) => (state.failure = new Error("offline")),
        tries: (state: HarnessState) => state.fetchCalls,
      },
      {
        name: "a failing availability check",
        fail: (state: HarnessState) => (state.availabilityFails = true),
        tries: (state: HarnessState) => state.availabilityCalls,
      },
      {
        name: "an incomplete answer",
        fail: (state: HarnessState) => (state.incomplete = true),
        tries: (state: HarnessState) => state.fetchCalls,
      },
    ])("$name at one harness version is tried once by reads", async ({ fail, tries }) => {
      const state = createState();
      const manager = createManager({ provider, state, cachePath: await createCachePath() });
      try {
        await manager.getProvider({ provider, wait: true });
        const triesBefore = tries(state);

        const readAtNewVersion = async () => {
          const inspectsBefore = state.inspectCalls;
          advancePastInspectCache();
          manager.getSnapshot();
          await vi.waitFor(() => expect(state.inspectCalls).toBeGreaterThan(inspectsBefore));
          await settle();
        };

        state.version = "2.1.355";
        fail(state);
        await readAtNewVersion();
        await vi.waitFor(() => expect(tries(state)).toBe(triesBefore + 1));
        expect(modelIds(await manager.getProvider({ provider }))).toEqual(["model-a"]);

        for (let read = 0; read < 3; read += 1) await readAtNewVersion();
        await manager.getProvider({ provider });
        expect(tries(state)).toBe(triesBefore + 1);

        await manager.refreshSettingsSnapshot({ providers: [provider] });
        expect(tries(state)).toBe(triesBefore + 2);
        await readAtNewVersion();
        expect(tries(state)).toBe(triesBefore + 2);

        state.version = "2.1.356";
        await readAtNewVersion();
        await vi.waitFor(() => expect(tries(state)).toBe(triesBefore + 3));
        await readAtNewVersion();
        expect(tries(state)).toBe(triesBefore + 3);
        expect(modelIds(await manager.getProvider({ provider }))).toEqual(["model-a"]);
      } finally {
        await manager.shutdown();
      }
    });

    test("an error with nothing saved is not retried by reads at the same version", async () => {
      const state = createState({ failure: new Error("offline") });
      const manager = createManager({ provider, state, cachePath: await createCachePath() });
      try {
        // A workspace read retries an error entry; the failed version stops that retry.
        const cwd = tmpdir();
        expect(await manager.getProvider({ provider, cwd, wait: true })).toMatchObject({
          status: "error",
        });
        expect(state.fetchCalls).toBe(1);

        for (let read = 0; read < 3; read += 1) {
          advancePastInspectCache();
          await manager.getProvider({ provider, cwd, wait: true });
          await settle();
        }
        expect(state.fetchCalls).toBe(1);

        state.failure = undefined;
        state.version = "2.1.355";
        advancePastInspectCache();
        await manager.getProvider({ provider, cwd, wait: true });
        await vi.waitFor(async () => {
          expect(await manager.getProvider({ provider, cwd })).toMatchObject({ status: "ready" });
        });
        expect(state.fetchCalls).toBe(2);
      } finally {
        await manager.shutdown();
      }
    });

    test("an incomplete answer after a version change keeps the saved list", async () => {
      const cachePath = await createCachePath();
      const state = createState();
      const first = createManager({ provider, state, cachePath });
      try {
        await first.getProvider({ provider, wait: true });
      } finally {
        await first.shutdown();
      }

      state.version = "2.1.355";
      state.models = ["manifest-only"];
      state.incomplete = true;
      const second = createManager({ provider, state, cachePath });
      try {
        const entry = await second.getProvider({ provider, wait: true });
        expect(modelIds(entry)).toEqual(["model-a"]);
      } finally {
        await second.shutdown();
      }
    });

    test("a failed refresh keeps the saved list visible", async () => {
      const cachePath = await createCachePath();
      const state = createState();
      const manager = createManager({ provider, state, cachePath });
      try {
        await manager.getProvider({ provider, wait: true });
        state.failure = new Error("harness is offline");
        await manager.refreshSettingsSnapshot({ providers: [provider] });
        expect(await manager.getProvider({ provider })).toMatchObject({
          status: "ready",
          models: [expect.objectContaining({ id: "model-a" })],
        });
      } finally {
        await manager.shutdown();
      }
    });

    test("a failed first load with nothing saved is an error", async () => {
      const state = createState({ failure: new Error("harness is offline") });
      const manager = createManager({ provider, state, cachePath: await createCachePath() });
      try {
        expect(await manager.getProvider({ provider, wait: true })).toMatchObject({
          status: "error",
          error: "harness is offline",
        });
      } finally {
        await manager.shutdown();
      }
    });

    test("a harness that is not installed stays unavailable even with a saved list", async () => {
      const cachePath = await createCachePath();
      const state = createState();
      const first = createManager({ provider, state, cachePath });
      try {
        await first.getProvider({ provider, wait: true });
      } finally {
        await first.shutdown();
      }

      state.available = false;
      const second = createManager({ provider, state, cachePath });
      try {
        expect(await second.getProvider({ provider, wait: true })).toMatchObject({
          status: "unavailable",
        });
      } finally {
        await second.shutdown();
      }
    });
  },
);

describe("a provider that does not follow the harness version", () => {
  test("keeps its binary fingerprint and shows the error when its fetch fails", async () => {
    const cachePath = await createCachePath();
    const state = createState();
    const first = createManager({ provider: "codex", state, cachePath, followsVersion: false });
    try {
      await first.getProvider({ provider: "codex", wait: true });
    } finally {
      await first.shutdown();
    }
    expect(await readSavedEntries(cachePath, "codex")).toEqual([
      expect.objectContaining({ binaryFingerprint: "binary:2.1.354" }),
    ]);

    state.version = "2.1.355";
    state.failure = new Error("harness is offline");
    const second = createManager({ provider: "codex", state, cachePath, followsVersion: false });
    try {
      expect(await second.getProvider({ provider: "codex", wait: true })).toMatchObject({
        status: "error",
      });
    } finally {
      await second.shutdown();
    }
  });
});

interface FakeHarness {
  dir: string;
  script: string;
  setVersion(version: string): Promise<void>;
  setModels(ids: string[]): Promise<void>;
  /** Makes `model/list` answer with this raw result, or an error when it is undefined. */
  setModelListResult(result: unknown): Promise<void>;
  listCalls(): Promise<number>;
}

/**
 * A stand-in for the harness command: prints the version stored in `version.txt` for `--version`
 * and answers the Codex app-server calls a catalogue fetch makes, logging each `model/list`.
 */
async function createFakeHarness(versionLine: (version: string) => string): Promise<FakeHarness> {
  const dir = await mkdtemp(path.join(tmpdir(), "paseo-fake-harness-"));
  tempDirs.push(dir);
  const script = path.join(dir, "harness");
  await writeFile(
    script,
    `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const read = (name) => fs.readFileSync(path.join(__dirname, name), "utf8");
const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write(${JSON.stringify(versionLine("__VERSION__"))}.replace("__VERSION__", read("version.txt").trim()) + "\\n");
  process.exit(0);
}
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  if (message.method === "model/list") {
    fs.appendFileSync(path.join(__dirname, "calls.log"), "model/list\\n");
    const result = JSON.parse(read("model-list.json"));
    if (result === null) send({ id: message.id, error: { code: -32000, message: "model/list failed" } });
    else send({ id: message.id, result });
    return;
  }
  const results = {
    initialize: { userAgent: "codex/0.179.0" },
    "collaborationMode/list": { data: [] },
    "config/read": { config: {} },
    getUserSavedConfig: { config: {} },
  };
  send({ id: message.id, result: results[message.method] ?? {} });
});
`,
    "utf8",
  );
  await chmod(script, 0o755);
  const harness: FakeHarness = {
    dir,
    script,
    setVersion: (version) => writeFile(path.join(dir, "version.txt"), version, "utf8"),
    setModels: (ids) => harness.setModelListResult({ data: ids.map((id) => ({ id })) }),
    setModelListResult: (result) =>
      writeFile(path.join(dir, "model-list.json"), JSON.stringify(result ?? null), "utf8"),
    listCalls: async () =>
      (await readFile(path.join(dir, "calls.log"), "utf8").catch(() => ""))
        .split("\n")
        .filter(Boolean).length,
  };
  await harness.setVersion("0.179.0");
  await harness.setModels(["gpt-a"]);
  return harness;
}

function onlyProviders(enabled: AgentProvider[]): Record<string, { enabled: false }> {
  return Object.fromEntries(
    BUILTIN_PROVIDER_IDS.filter((id) => !enabled.includes(id)).map((id) => [
      id,
      { enabled: false },
    ]),
  );
}

describe.skipIf(isPlatform("win32"))("real harness clients", () => {
  function createCodexManager(options: {
    harness: FakeHarness;
    cachePath: string;
    logger?: ReturnType<typeof createTestLogger>;
  }): ProviderSnapshotManager {
    return new ProviderSnapshotManager({
      logger: options.logger ?? createTestLogger(),
      providerOverrides: onlyProviders(["codex"]),
      extraClients: {
        codex: new CodexAppServerAgentClient(createTestLogger(), {
          command: { mode: "replace", argv: [options.harness.script] },
        }),
      },
      catalogCachePath: options.cachePath,
    });
  }

  test("Codex asks the app server once, reuses the saved list on restart and asks again when the version changes", async () => {
    const harness = await createFakeHarness((version) => `codex-cli ${version}`);
    const cachePath = await createCachePath();

    const first = createCodexManager({ harness, cachePath });
    try {
      expect(modelIds(await first.getProvider({ provider: "codex", wait: true }))).toEqual([
        "gpt-a",
      ]);
    } finally {
      await first.shutdown();
    }
    expect(await harness.listCalls()).toBe(1);

    await harness.setModels(["gpt-a", "gpt-b"]);
    const second = createCodexManager({ harness, cachePath });
    try {
      expect(modelIds(await second.getProvider({ provider: "codex", wait: true }))).toEqual([
        "gpt-a",
      ]);
    } finally {
      await second.shutdown();
    }
    expect(await harness.listCalls()).toBe(1);

    await harness.setVersion("0.180.0");
    const third = createCodexManager({ harness, cachePath });
    try {
      expect(modelIds(await third.getProvider({ provider: "codex", wait: true }))).toEqual([
        "gpt-a",
        "gpt-b",
      ]);
    } finally {
      await third.shutdown();
    }
    expect(await harness.listCalls()).toBe(2);
    expect(await readSavedEntries(cachePath, "codex")).toEqual([
      expect.objectContaining({ binaryFingerprint: "version:0.180.0" }),
    ]);
  });

  test("Codex keeps the saved list when model/list fails and says why in the log", async () => {
    const harness = await createFakeHarness((version) => `codex-cli ${version}`);
    const cachePath = await createCachePath();
    const first = createCodexManager({ harness, cachePath });
    try {
      await first.getProvider({ provider: "codex", wait: true });
    } finally {
      await first.shutdown();
    }
    const savedBefore = await readFile(cachePath, "utf8");

    await harness.setVersion("0.180.0");
    await harness.setModelListResult(undefined);
    const warnings: Array<Record<string, unknown>> = [];
    const logger = createTestLogger();
    const warn = vi.spyOn(logger, "warn").mockImplementation(((entry: Record<string, unknown>) => {
      warnings.push(entry);
    }) as never);
    const second = createCodexManager({ harness, cachePath, logger });
    try {
      expect(await second.getProvider({ provider: "codex", wait: true })).toMatchObject({
        status: "ready",
        models: [expect.objectContaining({ id: "gpt-a" })],
      });
    } finally {
      await second.shutdown();
      warn.mockRestore();
    }
    expect(warnings).toEqual([
      expect.objectContaining({ provider: "codex", err: expect.any(Error) }),
    ]);
    expect(await readFile(cachePath, "utf8")).toBe(savedBefore);
  });

  test("Codex reports an unreadable model list as an error and saves nothing", async () => {
    const harness = await createFakeHarness((version) => `codex-cli ${version}`);
    await harness.setModelListResult({ data: "not a list" });
    const cachePath = await createCachePath();
    const manager = createCodexManager({ harness, cachePath });
    try {
      expect(await manager.getProvider({ provider: "codex", wait: true })).toMatchObject({
        status: "error",
      });
    } finally {
      await manager.shutdown();
    }
    await expect(readFile(cachePath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("a custom provider extending codex through a wrapper command follows the version the wrapper reports", async () => {
    const harness = await createFakeHarness((version) => `codex-cli ${version}`);
    const cachePath = await createCachePath();
    const create = () =>
      new ProviderSnapshotManager({
        logger: createTestLogger(),
        providerOverrides: {
          ...onlyProviders([]),
          "wrapped-codex": {
            extends: "codex",
            label: "Wrapped Codex",
            command: [harness.script],
            additionalModels: [{ id: "configured-extra", label: "Configured extra" }],
          },
        },
        catalogCachePath: cachePath,
      });

    const first = create();
    try {
      expect(modelIds(await first.getProvider({ provider: "wrapped-codex", wait: true }))).toEqual([
        "gpt-a",
        "configured-extra",
      ]);
    } finally {
      await first.shutdown();
    }

    // Same wrapper file, a new harness version behind it, and the harness now fails.
    await harness.setVersion("0.180.0");
    await harness.setModelListResult(undefined);
    const second = create();
    try {
      expect(modelIds(await second.getProvider({ provider: "wrapped-codex", wait: true }))).toEqual(
        ["gpt-a", "configured-extra"],
      );
    } finally {
      await second.shutdown();
    }
    expect(await harness.listCalls()).toBe(2);
  });

  test("Claude asks the harness once, reuses the saved list on restart and asks again when the version changes", async () => {
    const harness = await createFakeHarness((version) => `${version} (Claude Code)`);
    await harness.setVersion("2.1.354");
    const cachePath = await createCachePath();
    let discoveries = 0;
    const create = () =>
      new ProviderSnapshotManager({
        logger: createTestLogger(),
        providerOverrides: onlyProviders(["claude"]),
        extraClients: {
          claude: new ClaudeAgentClient({
            logger: createTestLogger(),
            resolveVersion: async () => "2.1.354",
            runtimeSettings: {
              command: { mode: "replace", argv: [harness.script] },
              env: { CLAUDE_CONFIG_DIR: harness.dir },
            },
            discoverModels: async () => {
              discoveries += 1;
              return [];
            },
          }),
        },
        catalogCachePath: cachePath,
      });

    for (const expected of [1, 1]) {
      const manager = create();
      try {
        expect(await manager.getProvider({ provider: "claude", wait: true })).toMatchObject({
          status: "ready",
        });
      } finally {
        await manager.shutdown();
      }
      expect(discoveries).toBe(expected);
    }

    await harness.setVersion("2.1.355");
    const manager = create();
    try {
      await manager.getProvider({ provider: "claude", wait: true });
    } finally {
      await manager.shutdown();
    }
    expect(discoveries).toBe(2);
    expect(await readSavedEntries(cachePath, "claude")).toEqual([
      expect.objectContaining({ binaryFingerprint: "version:2.1.355" }),
    ]);
  });

  test("Claude keeps the saved list when discovery fails after a version change", async () => {
    const harness = await createFakeHarness((version) => `${version} (Claude Code)`);
    await harness.setVersion("2.1.354");
    const cachePath = await createCachePath();
    let failing = false;
    const create = () =>
      new ProviderSnapshotManager({
        logger: createTestLogger(),
        providerOverrides: onlyProviders(["claude"]),
        extraClients: {
          claude: new ClaudeAgentClient({
            logger: createTestLogger(),
            resolveVersion: async () => "2.1.354",
            runtimeSettings: {
              command: { mode: "replace", argv: [harness.script] },
              env: { CLAUDE_CONFIG_DIR: harness.dir },
            },
            discoverModels: async () => {
              if (failing) throw new Error("discovery failed");
              return [
                {
                  value: "opus",
                  resolvedModel: "claude-opus-5-6",
                  displayName: "Opus",
                  description: "Opus 5.6 · For complex work",
                },
              ];
            },
          }),
        },
        catalogCachePath: cachePath,
      });

    const first = create();
    let saved: string[] = [];
    try {
      saved = modelIds(await first.getProvider({ provider: "claude", wait: true }));
    } finally {
      await first.shutdown();
    }
    const savedBefore = await readFile(cachePath, "utf8");

    failing = true;
    await harness.setVersion("2.1.355");
    const second = create();
    try {
      const entry = await second.getProvider({ provider: "claude", wait: true });
      expect(entry.status).toBe("ready");
      expect(saved).toContain("claude-opus-5-6");
      expect(modelIds(entry)).toEqual(saved);
    } finally {
      await second.shutdown();
    }
    expect(await readFile(cachePath, "utf8")).toBe(savedBefore);
  });
});

describe("background refresh schedule", () => {
  test("does not schedule Claude or Codex", () => {
    const scheduled: number[] = [];
    const timers: ProviderRefreshTimers = {
      now: () => Date.now(),
      schedule: (_run, delayMs) => {
        scheduled.push(delayMs);
        return () => undefined;
      },
    };
    const manager = new ProviderSnapshotManager({
      logger: createTestLogger(),
      providerOverrides: onlyProviders(["claude", "codex"]),
      backgroundRefresh: { intervalMs: 30 * 60_000, timers },
    });
    try {
      expect(scheduled).toEqual([]);
    } finally {
      manager.destroy();
    }
  });
});
