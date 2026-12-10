import type { AgentLatestRecap } from "@getpaseo/protocol/messages";
import {
  StructuredAgentAbortedError,
  StructuredAgentFallbackError,
} from "./agent/agent-response-loop.js";
import type { AgentTimelineItem } from "./agent/agent-sdk-types.js";

/** How long nobody may view an agent before it gets a recap. */
export const RECAP_AWAY_MS = 5 * 60_000;
/** How often agents are checked. A recap can start up to this long after the agent became due. */
const RECAP_TICK_MS = 15_000;
/** How often a running recap checks whether someone opened the agent. */
const RECAP_VIEW_POLL_MS = 1_000;

export interface RecapAgentState {
  /** The recap switch is on and this daemon may write recaps. */
  enabled: boolean;
  internal: boolean;
  background: boolean;
  archived: boolean;
  lifecycle: string;
  /** A client that is present now has this agent open. */
  viewed: boolean;
  lastViewedAtMs: number;
  /** Seq of the last active user or assistant row; null when there is none. */
  lastConversationSeq: number | null;
  hasAssistantRow: boolean;
  /**
   * A client viewed this agent, or it got new conversation content, since this daemon started. An
   * agent that stayed untouched is not recapped after a restart or an upgrade.
   */
  activeSinceStart: boolean;
  epoch: string;
  latestRecap: Pick<AgentLatestRecap, "createdAt" | "afterSeq" | "epoch"> | null;
}

/** Whether an agent is due for a recap now. Pure, so each condition has a test. */
export function shouldGenerateRecap(
  state: RecapAgentState,
  nowMs: number,
  awayMs: number = RECAP_AWAY_MS,
): boolean {
  if (!state.enabled) return false;
  if (state.internal || state.background || state.archived) return false;
  if (state.lifecycle !== "idle") return false;
  if (state.viewed || nowMs - state.lastViewedAtMs < awayMs) return false;
  if (!state.hasAssistantRow || state.lastConversationSeq === null) return false;
  if (!state.activeSinceStart) return false;
  const recap = state.latestRecap;
  if (!recap) return true;
  // A rewind can lower the seq, so a different seq or epoch both mean new content.
  const hasNewContent = recap.epoch !== state.epoch || recap.afterSeq !== state.lastConversationSeq;
  // One recap per away period: a recap made after the last view waits for the next view.
  const recapIsFromThisAwayPeriod = Date.parse(recap.createdAt) >= state.lastViewedAtMs;
  return hasNewContent && !recapIsFromThisAwayPeriod;
}

export interface RecapAgentSummary {
  id: string;
  cwd: string;
  lifecycle: string;
  internal: boolean;
  background: boolean;
  archived: boolean;
  latestRecap: AgentLatestRecap | null;
}

export interface RecapConversation {
  epoch: string;
  /** The newest rows only; the service never needs the full history. */
  rows: ReadonlyArray<{ seq: number; item: AgentTimelineItem; timestamp: string }>;
}

export interface GeneratedRecapResult {
  text: string;
  provider: string;
  model: string | null;
  modelLabel: string | null;
}

export interface SessionRecapPorts {
  isEnabled(): boolean;
  listAgents(): Promise<RecapAgentSummary[]>;
  readConversation(agentId: string): Promise<RecapConversation | null>;
  /** True while any client on any connection has this agent open. */
  isViewed(agentId: string): boolean;
  /** When a client last had this agent open, or null when none did since the daemon started. */
  lastViewedAtMs(agentId: string): number | null;
  /** Null when no provider is a candidate. Throws when every candidate fails. */
  generate(input: {
    agentId: string;
    cwd: string;
    items: AgentTimelineItem[];
    signal: AbortSignal;
  }): Promise<GeneratedRecapResult | null>;
  store(agentId: string, recap: AgentLatestRecap): Promise<void>;
}

interface RecapLogger {
  warn(bindings: object, message: string): void;
}

interface ConversationSnapshot {
  epoch: string;
  lastConversationSeq: number | null;
  lastConversationAtMs: number | null;
  hasAssistantRow: boolean;
  items: AgentTimelineItem[];
}

function snapshotConversation(conversation: RecapConversation): ConversationSnapshot {
  let lastConversationSeq: number | null = null;
  let lastConversationAtMs: number | null = null;
  let hasAssistantRow = false;
  for (const row of conversation.rows) {
    if (row.item.type === "assistant_message") hasAssistantRow = true;
    if (row.item.type === "assistant_message" || row.item.type === "user_message") {
      lastConversationSeq = row.seq;
      const at = Date.parse(row.timestamp);
      lastConversationAtMs = Number.isNaN(at) ? null : at;
    }
  }
  return {
    epoch: conversation.epoch,
    lastConversationSeq,
    lastConversationAtMs,
    hasAssistantRow,
    items: conversation.rows.map((row) => row.item),
  };
}

/**
 * Writes one recap for an idle agent after nobody has viewed it for a while. It keeps the newest
 * recap only, never adds to the agent's history, and drops a run as soon as someone opens the agent.
 */
export class SessionRecapService {
  private readonly lastViewedAtMs = new Map<string, number>();
  /** Agents a client has viewed while this daemon ran. */
  private readonly viewedSinceStart = new Set<string>();
  /** The content and view time of the last attempt, so a failed attempt is not repeated. */
  private readonly attempted = new Map<
    string,
    { seq: number | null; epoch: string; viewedAtMs: number }
  >();
  private readonly running = new Map<string, AbortController>();
  private readonly startedAtMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  private stopped = false;

  constructor(
    private readonly ports: SessionRecapPorts,
    private readonly logger: RecapLogger,
    private readonly options: {
      now?: () => number;
      awayMs?: number;
      tickMs?: number;
      viewPollMs?: number;
    } = {},
  ) {
    this.startedAtMs = this.now();
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.options.tickMs ?? RECAP_TICK_MS);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const controller of this.running.values()) controller.abort();
  }

  /** Checks every agent once. Runs one recap at a time so quota and processes stay bounded. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const agents = await this.ports.listAgents();
      this.forgetMissingAgents(agents);
      for (const agent of agents) this.sampleViewing(agent.id);
      if (!this.ports.isEnabled()) return;
      for (const agent of agents) {
        // The switch and a shutdown can change while an earlier agent is being recapped.
        if (this.stopped || !this.ports.isEnabled()) return;
        await this.maybeRecap(agent);
      }
    } finally {
      this.ticking = false;
    }
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  /** An agent that left the list (closed or deleted) keeps no state, so the maps stay small. */
  private forgetMissingAgents(agents: readonly RecapAgentSummary[]): void {
    const known = new Set(agents.map((agent) => agent.id));
    for (const map of [this.lastViewedAtMs, this.attempted]) {
      for (const agentId of map.keys()) if (!known.has(agentId)) map.delete(agentId);
    }
    for (const agentId of this.viewedSinceStart) {
      if (!known.has(agentId)) this.viewedSinceStart.delete(agentId);
    }
  }

  private sampleViewing(agentId: string): void {
    const viewedAtMs = this.ports.lastViewedAtMs(agentId);
    if (viewedAtMs !== null) {
      this.lastViewedAtMs.set(agentId, Math.max(viewedAtMs, this.lastViewedAtMs.get(agentId) ?? 0));
      this.viewedSinceStart.add(agentId);
    } else if (!this.lastViewedAtMs.has(agentId)) {
      this.lastViewedAtMs.set(agentId, this.startedAtMs);
    }
  }

  private async maybeRecap(agent: RecapAgentSummary): Promise<void> {
    if (agent.internal || agent.background || agent.archived || agent.lifecycle !== "idle") return;
    if (this.running.has(agent.id)) return;
    this.sampleViewing(agent.id);
    const viewedAtMs = this.lastViewedAtMs.get(agent.id) ?? this.startedAtMs;
    if (this.now() - viewedAtMs < (this.options.awayMs ?? RECAP_AWAY_MS)) return;
    // A recap made after the last view waits for the next view. Checking this first spares the
    // timeline read for every idle agent that already has its recap.
    const stored = agent.latestRecap;
    if (stored && Date.parse(stored.createdAt) >= viewedAtMs) return;

    const conversation = await this.ports.readConversation(agent.id);
    if (!conversation) return;
    const snapshot = snapshotConversation(conversation);
    const previous = this.attempted.get(agent.id);
    if (
      previous &&
      previous.seq === snapshot.lastConversationSeq &&
      previous.epoch === snapshot.epoch &&
      previous.viewedAtMs === viewedAtMs
    ) {
      return;
    }
    const due = shouldGenerateRecap(
      {
        enabled: true,
        internal: agent.internal,
        background: agent.background,
        archived: agent.archived,
        lifecycle: agent.lifecycle,
        viewed: this.ports.isViewed(agent.id),
        lastViewedAtMs: viewedAtMs,
        lastConversationSeq: snapshot.lastConversationSeq,
        hasAssistantRow: snapshot.hasAssistantRow,
        activeSinceStart:
          this.viewedSinceStart.has(agent.id) ||
          (snapshot.lastConversationAtMs !== null &&
            snapshot.lastConversationAtMs >= this.startedAtMs),
        epoch: snapshot.epoch,
        latestRecap: agent.latestRecap,
      },
      this.now(),
      this.options.awayMs,
    );
    if (!due) return;
    await this.run(agent, snapshot, viewedAtMs);
  }

  private async run(
    agent: RecapAgentSummary,
    snapshot: ConversationSnapshot,
    viewedAtMs: number,
  ): Promise<void> {
    if (this.stopped) return;
    const controller = new AbortController();
    this.running.set(agent.id, controller);
    const watcher = setInterval(() => {
      if (this.ports.isViewed(agent.id)) {
        this.sampleViewing(agent.id);
        controller.abort();
      }
    }, this.options.viewPollMs ?? RECAP_VIEW_POLL_MS);
    watcher.unref?.();
    try {
      const generated = await this.ports.generate({
        agentId: agent.id,
        cwd: agent.cwd,
        items: snapshot.items,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      this.attempted.set(agent.id, {
        seq: snapshot.lastConversationSeq,
        epoch: snapshot.epoch,
        viewedAtMs,
      });
      if (!generated || snapshot.lastConversationSeq === null) return;
      if (await this.conversationChanged(agent.id, snapshot)) return;
      await this.store(agent.id, snapshot.lastConversationSeq, snapshot.epoch, generated);
    } catch (error) {
      if (controller.signal.aborted || error instanceof StructuredAgentAbortedError) return;
      this.attempted.set(agent.id, {
        seq: snapshot.lastConversationSeq,
        epoch: snapshot.epoch,
        viewedAtMs,
      });
      this.logger.warn(
        {
          agentId: agent.id,
          err: error,
          attempts: error instanceof StructuredAgentFallbackError ? error.attempts : undefined,
        },
        "Session recap: no provider produced a recap",
      );
    } finally {
      clearInterval(watcher);
      this.running.delete(agent.id);
    }
  }

  private async store(
    agentId: string,
    afterSeq: number,
    epoch: string,
    generated: GeneratedRecapResult,
  ): Promise<void> {
    try {
      await this.ports.store(agentId, {
        text: generated.text,
        provider: generated.provider,
        model: generated.model,
        modelLabel: generated.modelLabel,
        createdAt: new Date(this.now()).toISOString(),
        afterSeq,
        epoch,
      });
    } catch (error) {
      this.logger.warn({ agentId, err: error }, "Session recap: could not store the recap");
    }
  }

  private async conversationChanged(
    agentId: string,
    snapshot: ConversationSnapshot,
  ): Promise<boolean> {
    const latest = await this.ports.readConversation(agentId);
    if (!latest) return true;
    const current = snapshotConversation(latest);
    return (
      current.epoch !== snapshot.epoch ||
      current.lastConversationSeq !== snapshot.lastConversationSeq
    );
  }
}
