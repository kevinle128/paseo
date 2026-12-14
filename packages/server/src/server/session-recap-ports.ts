import { stat } from "node:fs/promises";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import type { AgentManager } from "./agent/agent-manager.js";
import type { AgentStorage } from "./agent/agent-storage.js";
import type { ProviderSnapshotEntry } from "./agent/agent-sdk-types.js";
import {
  RECAP_TRANSCRIPT_ENTRIES,
  buildRecapTranscript,
  generateSessionRecap,
} from "./agent/session-recap-generator.js";
import {
  RecapProviderCooldown,
  resolveSessionRecapProviders,
} from "./agent/session-recap-providers.js";
import { describeHookAgent, type PluginLifecycle } from "./plugins/lifecycle/index.js";
import type { RecapAgentSummary, SessionRecapPorts } from "./session-recap-service.js";

interface SessionRecapPortDeps {
  agentManager: AgentManager;
  agentStorage: Pick<AgentStorage, "get" | "listActive" | "setLatestRecap">;
  readConfig: () => Pick<MutableDaemonConfig, "sessionRecap">;
  readProviderEntries: () => readonly ProviderSnapshotEntry[];
  lastAgentViewedAtMs: (agentId: string) => number | null;
  logger: { info: (obj: object, msg?: string) => void; warn: (obj: object, msg?: string) => void };
  /** Told when a recap is stored. Omitted where no plugin host runs. */
  lifecycle?: Pick<PluginLifecycle, "emit">;
  now?: () => number;
}

/** A stored agent that is not loaded is recapped only while it is this fresh. */
const CLOSED_AGENT_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

function latestMs(...values: Array<string | Date | null | undefined>): number | null {
  let latest: number | null = null;
  for (const value of values) {
    if (!value) continue;
    const ms = new Date(value).getTime();
    if (!Number.isNaN(ms) && (latest === null || ms > latest)) latest = ms;
  }
  return latest;
}

/** How many of the newest timeline rows a recap reads. */
const RECAP_TAIL_ROWS = RECAP_TRANSCRIPT_ENTRIES;

function resolveModelLabel(
  entries: readonly ProviderSnapshotEntry[],
  provider: string,
  model: string | null,
): string | null {
  if (!model) return null;
  const entry = entries.find((candidate) => candidate.provider === provider);
  return entry?.models?.find((candidate) => candidate.id === model)?.label ?? null;
}

/** Connects the recap service to the agent manager, agent storage, config and provider snapshots. */
export function createSessionRecapPorts(deps: SessionRecapPortDeps): SessionRecapPorts {
  const now = deps.now ?? Date.now;
  const cooldown = new RecapProviderCooldown(now);
  const candidateProviders = () =>
    resolveSessionRecapProviders({
      config: deps.readConfig(),
      entries: deps.readProviderEntries(),
    });

  async function listClosedAgents(loadedIds: ReadonlySet<string>): Promise<RecapAgentSummary[]> {
    const oldestMs = now() - CLOSED_AGENT_MAX_AGE_MS;
    const summaries: RecapAgentSummary[] = [];
    // Storage only: a closed agent is never loaded or resumed to write its recap.
    for (const record of await deps.agentStorage.listActive()) {
      // A record that is not loaded is closed, whatever its stored status says: a crash leaves
      // "running" or "idle" behind.
      if (loadedIds.has(record.id)) continue;
      const touchedAtMs = latestMs(record.updatedAt, record.lastActivityAt);
      if (touchedAtMs === null || touchedAtMs < oldestMs) continue;
      summaries.push({
        id: record.id,
        cwd: record.cwd,
        lifecycle: "closed",
        internal: record.internal === true,
        background: record.background === true,
        archived: false,
        touchedAtMs,
        latestRecap: record.latestRecap ?? null,
      });
    }
    return summaries;
  }

  return {
    isEnabled: () => deps.readConfig().sessionRecap?.enabled !== false,
    wasViewedSinceStart: (agentId) => deps.lastAgentViewedAtMs(agentId) !== null,
    providerStatus() {
      const providers = candidateProviders();
      if (providers.length === 0) return "none";
      return providers.every((candidate) => cooldown.isCoolingDown(candidate.provider))
        ? "cooling"
        : "ready";
    },
    async listAgents() {
      const summaries: RecapAgentSummary[] = [];
      const loadedIds = new Set<string>();
      for (const agent of deps.agentManager.listAgents()) {
        loadedIds.add(agent.id);
        const record = await deps.agentStorage.get(agent.id);
        summaries.push({
          id: agent.id,
          cwd: agent.cwd,
          lifecycle: agent.lifecycle,
          internal: agent.internal === true,
          background: agent.background === true,
          archived: Boolean(record?.archivedAt),
          touchedAtMs: latestMs(agent.updatedAt, record?.updatedAt),
          latestRecap: record?.latestRecap ?? null,
        });
      }
      return [...summaries, ...(await listClosedAgents(loadedIds))];
    },
    async readConversation(agentId) {
      // Only the newest rows are read: the recap needs no more, and the timeline read is
      // synchronous, so a full history of every agent would block the daemon. The read goes to
      // storage and does not load the agent.
      let page;
      try {
        page = await deps.agentManager.fetchTimeline(agentId, {
          direction: "tail",
          limit: RECAP_TAIL_ROWS,
        });
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("Unknown agent")) return null;
        throw error;
      }
      return {
        epoch: page.epoch,
        rows: page.rows.map((row) => ({ seq: row.seq, item: row.item, timestamp: row.timestamp })),
      };
    },
    async generate(input) {
      const entries = deps.readProviderEntries();
      const providers = candidateProviders().filter(
        (candidate) => !cooldown.isCoolingDown(candidate.provider),
      );
      if (providers.length === 0) return null;
      // A folder that is gone fails the spawn of every provider, which says nothing about them.
      const folder = await stat(input.cwd).catch(() => null);
      if (!folder?.isDirectory()) throw new Error(`The agent folder does not exist: ${input.cwd}`);
      const generated = await generateSessionRecap({
        manager: deps.agentManager,
        cwd: input.cwd,
        transcript: buildRecapTranscript(input.items),
        providers,
        signal: input.signal,
        logger: deps.logger,
        onProviderFailure: (provider) => {
          cooldown.start(provider);
          deps.logger.info(
            { agentId: input.agentId, provider },
            "Session recap: provider failed, leaving it out for 30 min",
          );
        },
      });
      if (!generated) return null;
      return {
        ...generated,
        modelLabel: resolveModelLabel(entries, generated.provider, generated.model),
      };
    },
    async store(agentId, recap) {
      // The committed record is null when storage skipped the write, so a skipped write emits
      // nothing. The record also says whether the agent was archived while the recap was generated.
      const record = deps.agentManager.getAgent(agentId)
        ? await deps.agentManager.setLatestRecap(agentId, recap)
        : await deps.agentStorage.setLatestRecap(agentId, recap);
      if (!record || record.archivedAt || record.internal || record.background) return;
      deps.lifecycle?.emit("agent.recap.after", {
        agent: describeHookAgent(record),
        recap: { text: recap.text, at: recap.createdAt },
      });
    },
  };
}
