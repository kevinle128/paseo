import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import type { AgentManager } from "./agent/agent-manager.js";
import type { AgentStorage } from "./agent/agent-storage.js";
import type { ProviderSnapshotEntry } from "./agent/agent-sdk-types.js";
import {
  RECAP_TRANSCRIPT_ENTRIES,
  buildRecapTranscript,
  generateSessionRecap,
} from "./agent/session-recap-generator.js";
import { resolveSessionRecapProviders } from "./agent/session-recap-providers.js";
import type { SessionRecapPorts } from "./session-recap-service.js";

interface SessionRecapPortDeps {
  agentManager: AgentManager;
  agentStorage: Pick<AgentStorage, "get">;
  readConfig: () => Pick<MutableDaemonConfig, "sessionRecap">;
  readProviderEntries: () => readonly ProviderSnapshotEntry[];
  isAgentViewed: (agentId: string) => boolean;
  lastAgentViewedAtMs: (agentId: string) => number | null;
  logger: { info: (obj: object, msg?: string) => void; warn: (obj: object, msg?: string) => void };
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
  return {
    isEnabled: () => deps.readConfig().sessionRecap?.enabled !== false,
    isViewed: deps.isAgentViewed,
    lastViewedAtMs: deps.lastAgentViewedAtMs,
    async listAgents() {
      const summaries = [];
      for (const agent of deps.agentManager.listAgents()) {
        const record = await deps.agentStorage.get(agent.id);
        summaries.push({
          id: agent.id,
          cwd: agent.cwd,
          lifecycle: agent.lifecycle,
          internal: agent.internal === true,
          background: agent.background === true,
          archived: Boolean(record?.archivedAt),
          latestRecap: record?.latestRecap ?? null,
        });
      }
      return summaries;
    },
    async readConversation(agentId) {
      const head = await deps.agentManager.getLoadedTimelineHead(agentId);
      if (!head) return null;
      // Only the newest rows are read: the recap needs no more, and the timeline read is
      // synchronous, so a full history of every idle agent would block the daemon.
      const page = await deps.agentManager.fetchTimeline(agentId, {
        direction: "tail",
        limit: RECAP_TAIL_ROWS,
      });
      return {
        epoch: page.epoch,
        rows: page.rows.map((row) => ({ seq: row.seq, item: row.item, timestamp: row.timestamp })),
      };
    },
    async generate(input) {
      const entries = deps.readProviderEntries();
      const providers = resolveSessionRecapProviders({ config: deps.readConfig(), entries });
      const generated = await generateSessionRecap({
        manager: deps.agentManager,
        cwd: input.cwd,
        transcript: buildRecapTranscript(input.items),
        providers,
        signal: input.signal,
        logger: deps.logger,
      });
      if (!generated) return null;
      return {
        ...generated,
        modelLabel: resolveModelLabel(entries, generated.provider, generated.model),
      };
    },
    store: (agentId, recap) => deps.agentManager.setLatestRecap(agentId, recap),
  };
}
