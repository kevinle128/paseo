import type { AgentAttentionReason } from "@getpaseo/protocol/agent-attention-notification";

export const PRESENCE_THRESHOLD_MS = 180_000;

export interface ClientPresenceState {
  appVisible: boolean;
  lastActivityAtMs: number | null;
  focusedAgentId: string | null;
  focusedTerminalId: string | null;
}

/** Clients send a heartbeat every 15 s; three missed beats mean the client is gone or asleep. */
export const HEARTBEAT_FRESH_MS = 45_000;

export interface ClientFocusState {
  appVisible: boolean;
  focusedAgentId: string | null;
  /** When the daemon last received a heartbeat from this client. */
  lastHeartbeatAtMs: number | null;
  /** When the person last used the app, by the client's clock. */
  lastActivityAtMs: number | null;
}

/** Whether the person used the app within `withinMs`. A clock that runs ahead counts as now. */
export function isRecentlyActive(
  lastActivityAtMs: number | null,
  nowMs: number,
  withinMs: number,
): boolean {
  return lastActivityAtMs !== null && nowMs - Math.min(lastActivityAtMs, nowMs) <= withinMs;
}

/**
 * A client views an agent when the app is in front, the agent is open, heartbeats still arrive, and
 * the person used the app within `activeWithinMs`. A window left open on the agent while the person
 * works elsewhere keeps the app visible and the heartbeats flowing, so only the activity time tells
 * that it is not being looked at.
 */
export function isClientFocusingAgent(
  state: ClientFocusState,
  agentId: string,
  nowMs: number,
  activeWithinMs: number,
): boolean {
  if (!state.appVisible || state.focusedAgentId !== agentId || state.lastHeartbeatAtMs === null) {
    return false;
  }
  if (nowMs - Math.min(state.lastHeartbeatAtMs, nowMs) > HEARTBEAT_FRESH_MS) return false;
  return isRecentlyActive(state.lastActivityAtMs, nowMs, activeWithinMs);
}

export type AttentionFocusTarget = { kind: "agent"; id: string } | { kind: "terminal"; id: string };

export interface NotificationPlan {
  inAppRecipientIndex: number | null;
  shouldPush: boolean;
}

interface ComputeNotificationPlanInput {
  allStates: ClientPresenceState[];
  // A present, app-visible client focused on the attention target suppresses the
  // notification entirely. Pass null when the target should not suppress notifications.
  focusTarget: AttentionFocusTarget | null;
  // Whether a push notification is allowed when no client is present.
  pushEligible: boolean;
  nowMs: number;
}

function isFocusedOnTarget(
  state: ClientPresenceState,
  target: AttentionFocusTarget | null,
): boolean {
  if (target === null) {
    return false;
  }
  if (target.kind === "agent") {
    return state.focusedAgentId === target.id;
  }
  return state.focusedTerminalId === target.id;
}

export function computeNotificationPlan({
  allStates,
  focusTarget,
  pushEligible,
  nowMs,
}: ComputeNotificationPlanInput): NotificationPlan {
  let mostRecentPresentIndex: number | null = null;
  let mostRecentPresentAtMs = Number.NEGATIVE_INFINITY;

  for (const [clientIndex, state] of allStates.entries()) {
    const clampedActivityAtMs =
      state.lastActivityAtMs === null ? null : Math.min(state.lastActivityAtMs, nowMs);
    const isPresent =
      clampedActivityAtMs !== null && nowMs - clampedActivityAtMs <= PRESENCE_THRESHOLD_MS;

    if (!isPresent) {
      continue;
    }

    if (state.appVisible && isFocusedOnTarget(state, focusTarget)) {
      return { inAppRecipientIndex: null, shouldPush: false };
    }

    if (clampedActivityAtMs > mostRecentPresentAtMs) {
      mostRecentPresentIndex = clientIndex;
      mostRecentPresentAtMs = clampedActivityAtMs;
    }
  }

  if (mostRecentPresentIndex !== null) {
    return { inAppRecipientIndex: mostRecentPresentIndex, shouldPush: false };
  }

  return { inAppRecipientIndex: null, shouldPush: pushEligible };
}

export function isPushEligibleAttentionReason(_reason: AgentAttentionReason): boolean {
  return true;
}
