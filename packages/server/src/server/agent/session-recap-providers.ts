import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import {
  SESSION_RECAP_SAFE_MODES,
  isSessionRecapProviderSupported,
} from "@getpaseo/protocol/session-recap-providers";
import type { AgentSessionConfig, ProviderSnapshotEntry } from "./agent-sdk-types.js";
import type { StructuredGenerationProvider } from "./agent-response-loop.js";
import type { ProviderSnapshotManager } from "./provider-snapshot-manager.js";
import {
  resolveByModelSubstring,
  type StructuredGenerationProviderIdentifier,
} from "./structured-generation-providers.js";

export const INTERNAL_SAFE_MODE = SESSION_RECAP_SAFE_MODES;

/** A recap run was asked for on a provider that has no mode known to be safe. */
export class UnsafeRecapProviderError extends Error {
  constructor(readonly provider: string) {
    super(`Session recap has no safe mode for provider "${provider}"`);
    this.name = "UnsafeRecapProviderError";
  }
}

/** Forces the safe mode of the provider. Fails closed: a provider without one never runs. */
export function withInternalSafeMode(config: AgentSessionConfig): AgentSessionConfig {
  if (!isSessionRecapProviderSupported(config.provider)) {
    throw new UnsafeRecapProviderError(config.provider);
  }
  return { ...config, modeId: SESSION_RECAP_SAFE_MODES[config.provider] };
}

type SessionRecapConfig = NonNullable<MutableDaemonConfig["sessionRecap"]>;
type SessionRecapConfigPatch = Pick<MutableDaemonConfig, "sessionRecap">;

/** The model each of these providers writes into config when it is enabled and nothing is stored. */
const RECAP_DEFAULTS: Readonly<Record<string, StructuredGenerationProviderIdentifier>> = {
  claude: { modelSubstring: "haiku" },
  codex: { modelSubstring: "luna", thinkingOptionId: "low" },
  antigravity: { modelSubstring: "gemini-4-hydrogen", thinkingOptionId: "low" },
};

type RecapProviderEntries = NonNullable<SessionRecapConfig["providers"]>;

function resolveDefaultRecapEntries(
  entries: readonly ProviderSnapshotEntry[],
): RecapProviderEntries {
  const defaults: RecapProviderEntries = {};
  for (const entry of entries) {
    const identifier = RECAP_DEFAULTS[entry.provider];
    if (!identifier || !entry.enabled) continue;
    const resolved = resolveByModelSubstring([entry], identifier);
    if (!resolved?.model) continue;
    defaults[entry.provider] = {
      model: resolved.model,
      ...(resolved.thinkingOptionId ? { thinkingOptionId: resolved.thinkingOptionId } : {}),
    };
  }
  return defaults;
}

export interface RecapConfigWriter {
  get(): MutableDaemonConfig;
  patch(
    partial: (current: MutableDaemonConfig) => SessionRecapConfigPatch | Record<string, never>,
  ): Promise<unknown>;
}

/**
 * Writes the default recap model of each enabled provider that has none stored. A stored value,
 * `null` ("Not used") included, is never replaced: the check runs again on the config the write
 * is applied to, so a choice made while the models loaded still wins.
 */
export async function ensureDefaultRecapModels(options: {
  config: RecapConfigWriter;
  entries: readonly ProviderSnapshotEntry[];
}): Promise<void> {
  const defaults = resolveDefaultRecapEntries(options.entries);
  const missingFrom = (current: MutableDaemonConfig): RecapProviderEntries => {
    const stored = current.sessionRecap?.providers ?? {};
    return Object.fromEntries(
      Object.entries(defaults).filter(([provider]) => !(provider in stored)),
    );
  };
  if (Object.keys(missingFrom(options.config.get())).length === 0) return;
  await options.config.patch((current) => {
    const missing = missingFrom(current);
    return Object.keys(missing).length === 0 ? {} : { sessionRecap: { providers: missing } };
  });
}

/**
 * The providers a recap run may use: enabled, with a safe mode, with a stored model other than
 * "Not used", ordered by label so the order does not depend on config or registration order.
 */
export function resolveSessionRecapProviders(options: {
  config: Pick<MutableDaemonConfig, "sessionRecap">;
  entries: readonly ProviderSnapshotEntry[];
}): StructuredGenerationProvider[] {
  const stored = options.config.sessionRecap?.providers ?? {};
  const candidates: Array<{ label: string; provider: StructuredGenerationProvider }> = [];
  for (const entry of options.entries) {
    const choice = stored[entry.provider];
    if (!entry.enabled || !choice || choice.model === null) continue;
    if (!isSessionRecapProviderSupported(entry.provider)) continue;
    candidates.push({
      label: entry.label ?? entry.provider,
      provider: {
        provider: entry.provider,
        model: choice.model,
        ...(choice.thinkingOptionId ? { thinkingOptionId: choice.thinkingOptionId } : {}),
      },
    });
  }
  return candidates
    .toSorted((a, b) => a.label.localeCompare(b.label))
    .map((candidate) => candidate.provider);
}

interface DefaultRecapModelLogger {
  warn(bindings: object, message: string): void;
}

/**
 * Fills default recap models now and again whenever the config or a provider snapshot changes,
 * which covers a provider being enabled and a catalogue finishing its first load.
 */
export function keepDefaultRecapModels(options: {
  config: RecapConfigWriter & { onChange(listener: () => void): () => void };
  snapshotManager: Pick<ProviderSnapshotManager, "getSnapshot" | "on" | "off">;
  logger: DefaultRecapModelLogger;
}): () => void {
  const { config, snapshotManager, logger } = options;
  const fill = () => {
    const entries = snapshotManager.getSnapshot().records.map((record) => record.entry);
    ensureDefaultRecapModels({ config, entries }).catch((error) =>
      logger.warn({ err: error }, "Could not write the default session recap models"),
    );
  };
  const unsubscribeConfig = config.onChange(fill);
  snapshotManager.on("change", fill);
  fill();
  return () => {
    unsubscribeConfig();
    snapshotManager.off("change", fill);
  };
}

/** How long a provider that failed a recap attempt is left out of recap runs. */
export const RECAP_PROVIDER_COOLDOWN_MS = 30 * 60_000;

/**
 * Remembers, in memory only, which providers failed lately. A failure can be a quota, auth, model
 * or timeout error, and some providers report these as a bad answer, so every failure counts.
 */
export class RecapProviderCooldown {
  private readonly until = new Map<string, number>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly cooldownMs: number = RECAP_PROVIDER_COOLDOWN_MS,
  ) {}

  start(provider: string): void {
    this.until.set(provider, this.now() + this.cooldownMs);
  }

  isCoolingDown(provider: string): boolean {
    const until = this.until.get(provider);
    if (until === undefined) return false;
    if (until > this.now()) return true;
    this.until.delete(provider);
    return false;
  }
}
