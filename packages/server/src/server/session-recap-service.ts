import type { AgentLatestRecap } from "@getpaseo/protocol/messages";
import {
  StructuredAgentAbortedError,
  StructuredAgentFallbackError,
} from "./agent/agent-response-loop.js";
import type { AgentTimelineItem } from "./agent/agent-sdk-types.js";

/** How long after the agent's last message it gets its recap. */
export const RECAP_AWAY_MS = 5 * 60_000;
/** How often agents are checked. A recap can start up to this long after the agent became due. */
const RECAP_TICK_MS = 15_000;

export interface RecapAgentState {
  /** The recap switch is on and this daemon may write recaps. */
  enabled: boolean;
  internal: boolean;
  background: boolean;
  archived: boolean;
  lifecycle: string;
  /** When the agent wrote its last message; null when there is none. */
  lastAssistantAtMs: number | null;
  /** Seq of the last assistant row; null when there is none. */
  lastAssistantSeq: number | null;
  /**
   * A client viewed this agent, or it got a new agent message, since this daemon started. An agent
   * that stayed untouched is not recapped after a restart or an upgrade.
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
  if (!isRecapLifecycle(state.lifecycle)) return false;
  if (state.lastAssistantAtMs === null || state.lastAssistantSeq === null) return false;
  if (nowMs - state.lastAssistantAtMs < awayMs) return false;
  if (!state.activeSinceStart) return false;
  return !hasRecapFor(state.latestRecap, state.lastAssistantSeq, state.epoch);
}

/** An idle agent, or a closed one read from storage. A running agent waits for its turn to end. */
function isRecapLifecycle(lifecycle: string): boolean {
  return lifecycle === "idle" || lifecycle === "closed";
}

/** One recap per last row. A rewind can lower the seq, so a different seq or epoch is new content. */
function hasRecapFor(
  recap: Pick<AgentLatestRecap, "afterSeq" | "epoch"> | null,
  seq: number,
  epoch: string,
): boolean {
  return recap !== null && recap.afterSeq === seq && recap.epoch === epoch;
}

export interface RecapAgentSummary {
  id: string;
  cwd: string;
  lifecycle: string;
  internal: boolean;
  background: boolean;
  archived: boolean;
  /**
   * When the agent record last changed, or null when unknown. Every new message changes it, so it
   * lets an idle agent skip the timeline read while nothing happened.
   */
  touchedAtMs: number | null;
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

export type ProviderStatus = "ready" | "cooling" | "none";

export interface SessionRecapPorts {
  isEnabled(): boolean;
  listAgents(): Promise<RecapAgentSummary[]>;
  readConversation(agentId: string): Promise<RecapConversation | null>;
  /** True when a client on any connection had this agent open since the daemon started. */
  wasViewedSinceStart(agentId: string): boolean;
  /**
   * "none" when no provider is configured for recaps, "cooling" when every candidate failed lately
   * and rests, "ready" otherwise.
   */
  providerStatus(): ProviderStatus;
  /** Null when no provider is a candidate now. Throws when every candidate fails. */
  generate(input: {
    agentId: string;
    cwd: string;
    items: AgentTimelineItem[];
    signal: AbortSignal;
  }): Promise<GeneratedRecapResult | null>;
  store(agentId: string, recap: AgentLatestRecap): Promise<void>;
}

interface RecapLogger {
  info(bindings: object, message: string): void;
  warn(bindings: object, message: string): void;
  debug(bindings: object, message: string): void;
}

interface ConversationSnapshot {
  epoch: string;
  lastAssistantSeq: number | null;
  /** When the last assistant row was written; null when the newest rows hold none. */
  lastAssistantAtMs: number | null;
  items: AgentTimelineItem[];
}

function snapshotConversation(conversation: RecapConversation): ConversationSnapshot {
  let lastAssistantSeq: number | null = null;
  let lastAssistantAtMs: number | null = null;
  for (const row of conversation.rows) {
    if (row.item.type === "assistant_message") {
      lastAssistantSeq = row.seq;
      const at = Date.parse(row.timestamp);
      lastAssistantAtMs = Number.isNaN(at) ? null : at;
    }
  }
  return {
    epoch: conversation.epoch,
    lastAssistantSeq,
    lastAssistantAtMs,
    items: conversation.rows.map((row) => row.item),
  };
}

/**
 * Writes one recap for an agent that has been silent for a while. It keeps the newest recap
 * only, never adds to the agent's history, and finishes a run even when the user comes back.
 */
export class SessionRecapService {
  /** Agents a client has viewed while this daemon ran. */
  private readonly viewedSinceStart = new Set<string>();
  /** The content of the last attempt, so a failed attempt is not repeated. */
  private readonly attempted = new Map<string, { seq: number | null; epoch: string }>();
  /**
   * The record time at which an agent had nothing to recap, and whether a client had viewed it then.
   * Only a new change to the record, or a first view, can alter such a result, so the agent is not
   * read again before one of them.
   */
  private readonly settledAt = new Map<string, { touchedAtMs: number; viewed: boolean }>();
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
      if (!this.ports.isEnabled()) return;
      for (const agent of agents) {
        // The switch, a shutdown and the provider cooldown can change while an earlier agent is
        // being recapped. Agents left unchecked are due again at the next tick.
        if (this.stopped || !this.ports.isEnabled()) return;
        const providers = this.ports.providerStatus();
        if (providers !== "ready") {
          this.logger.debug(
            { providers },
            "Session recap: no provider can run, skipping this check",
          );
          return;
        }
        try {
          await this.maybeRecap(agent);
        } catch (error) {
          this.logger.warn({ agentId: agent.id, err: error }, "Session recap: check failed");
        }
      }
    } finally {
      this.ticking = false;
    }
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  /** An agent that left the list (archived or deleted) keeps no state, so the maps stay small. */
  private forgetMissingAgents(agents: readonly RecapAgentSummary[]): void {
    const known = new Set(agents.map((agent) => agent.id));
    for (const map of [this.attempted, this.settledAt]) {
      for (const agentId of map.keys()) if (!known.has(agentId)) map.delete(agentId);
    }
    for (const agentId of this.viewedSinceStart) {
      if (!known.has(agentId)) this.viewedSinceStart.delete(agentId);
    }
  }

  /** Cheap checks on the agent record. An agent that did not change costs no timeline read. */
  private canSkipBeforeRead(agent: RecapAgentSummary): boolean {
    if (
      agent.internal ||
      agent.background ||
      agent.archived ||
      !isRecapLifecycle(agent.lifecycle)
    ) {
      return true;
    }
    if (this.running.has(agent.id)) return true;
    const touchedAtMs = agent.touchedAtMs;
    if (touchedAtMs === null) return false;
    const settled = this.settledAt.get(agent.id);
    if (
      settled?.touchedAtMs === touchedAtMs &&
      settled.viewed === this.viewedSinceStart.has(agent.id)
    ) {
      return true;
    }
    // A recap made after the last change covers the last message.
    if (agent.latestRecap && Date.parse(agent.latestRecap.createdAt) >= touchedAtMs) return true;
    return !this.viewedSinceStart.has(agent.id) && touchedAtMs < this.startedAtMs;
  }

  /** Whether the newest rows already have a recap or a failed attempt. */
  private isSettled(agent: RecapAgentSummary, snapshot: ConversationSnapshot): boolean {
    const previous = this.attempted.get(agent.id);
    if (previous?.seq === snapshot.lastAssistantSeq && previous?.epoch === snapshot.epoch) {
      return true;
    }
    return (
      snapshot.lastAssistantSeq !== null &&
      hasRecapFor(agent.latestRecap, snapshot.lastAssistantSeq, snapshot.epoch)
    );
  }

  private async maybeRecap(agent: RecapAgentSummary): Promise<void> {
    if (this.ports.wasViewedSinceStart(agent.id)) this.viewedSinceStart.add(agent.id);
    if (this.canSkipBeforeRead(agent)) return;

    const conversation = await this.ports.readConversation(agent.id);
    if (!conversation) return;
    const snapshot = snapshotConversation(conversation);
    const activeSinceStart =
      this.viewedSinceStart.has(agent.id) ||
      (snapshot.lastAssistantAtMs !== null && snapshot.lastAssistantAtMs >= this.startedAtMs);
    // These results cannot change until the record changes or a client views the agent.
    if (
      this.isSettled(agent, snapshot) ||
      snapshot.lastAssistantSeq === null ||
      !activeSinceStart
    ) {
      if (agent.touchedAtMs !== null) {
        this.settledAt.set(agent.id, {
          touchedAtMs: agent.touchedAtMs,
          viewed: this.viewedSinceStart.has(agent.id),
        });
      }
      return;
    }
    const due = shouldGenerateRecap(
      {
        enabled: true,
        internal: agent.internal,
        background: agent.background,
        archived: agent.archived,
        lifecycle: agent.lifecycle,
        lastAssistantAtMs: snapshot.lastAssistantAtMs,
        lastAssistantSeq: snapshot.lastAssistantSeq,
        activeSinceStart,
        epoch: snapshot.epoch,
        latestRecap: agent.latestRecap,
      },
      this.now(),
      this.options.awayMs,
    );
    if (!due) return;
    await this.run(agent, snapshot);
  }

  private async run(agent: RecapAgentSummary, snapshot: ConversationSnapshot): Promise<void> {
    if (this.stopped) return;
    const controller = new AbortController();
    this.running.set(agent.id, controller);
    const startedAtMs = this.now();
    this.logger.info({ agentId: agent.id }, "Session recap: started");
    try {
      const generated = await this.ports.generate({
        agentId: agent.id,
        cwd: agent.cwd,
        items: snapshot.items,
        signal: controller.signal,
      });
      if (controller.signal.aborted) {
        this.logger.info({ agentId: agent.id }, "Session recap: aborted, the daemon is stopping");
        return;
      }
      if (!generated) {
        // Not an attempt: the agent stays due and is tried again once a provider can run.
        this.logger.info(
          { agentId: agent.id, providers: this.ports.providerStatus() },
          "Session recap: no provider could run, will try again later",
        );
        return;
      }
      this.attempted.set(agent.id, { seq: snapshot.lastAssistantSeq, epoch: snapshot.epoch });
      if (snapshot.lastAssistantSeq === null) return;
      if (await this.conversationChanged(agent.id, snapshot)) {
        this.logger.info(
          { agentId: agent.id, provider: generated.provider },
          "Session recap: discarded, conversation changed",
        );
        return;
      }
      const saved = await this.store(
        agent.id,
        snapshot.lastAssistantSeq,
        snapshot.epoch,
        generated,
      );
      if (!saved) return;
      this.logger.info(
        {
          agentId: agent.id,
          provider: generated.provider,
          model: generated.model,
          durationMs: this.now() - startedAtMs,
        },
        "Session recap: stored",
      );
    } catch (error) {
      if (controller.signal.aborted || error instanceof StructuredAgentAbortedError) {
        this.logger.info({ agentId: agent.id }, "Session recap: aborted, the daemon is stopping");
        return;
      }
      this.attempted.set(agent.id, { seq: snapshot.lastAssistantSeq, epoch: snapshot.epoch });
      this.logger.info(
        {
          agentId: agent.id,
          err: error,
          durationMs: this.now() - startedAtMs,
          attempts: error instanceof StructuredAgentFallbackError ? error.attempts : undefined,
        },
        "Session recap: failed, no provider produced a recap",
      );
    } finally {
      this.running.delete(agent.id);
    }
  }

  private async store(
    agentId: string,
    afterSeq: number,
    epoch: string,
    generated: GeneratedRecapResult,
  ): Promise<boolean> {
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
      return true;
    } catch (error) {
      this.logger.warn({ agentId, err: error }, "Session recap: could not store the recap");
      return false;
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
      current.epoch !== snapshot.epoch || current.lastAssistantSeq !== snapshot.lastAssistantSeq
    );
  }
}
