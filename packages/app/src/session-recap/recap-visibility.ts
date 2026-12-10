import type { AgentLatestRecap } from "@getpaseo/protocol/messages";

/** The part of a stream row the visibility rule reads. */
export interface RecapStreamRow {
  kind: string;
  timelineCursor?: { epoch: string; seq: number };
}

/**
 * The recap to show at the end of the chat, or null. A recap describes the conversation up to
 * `afterSeq`, so it is hidden once a newer user or assistant row exists, once the history was
 * replaced under a new epoch, or while a message of the user is on its way.
 */
export function selectVisibleRecap(input: {
  recap: AgentLatestRecap | undefined;
  enabled: boolean;
  rows: readonly RecapStreamRow[];
  hasPendingSubmission: boolean;
}): AgentLatestRecap | null {
  const { recap } = input;
  if (!recap || !input.enabled || input.hasPendingSubmission) return null;
  for (const row of input.rows) {
    if (row.kind !== "user_message" && row.kind !== "assistant_message") continue;
    const cursor = row.timelineCursor;
    if (!cursor) continue;
    if (cursor.epoch !== recap.epoch || cursor.seq > recap.afterSeq) return null;
  }
  return recap;
}
