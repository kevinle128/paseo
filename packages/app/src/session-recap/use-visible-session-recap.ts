import { useMemo } from "react";
import type { AgentLatestRecap } from "@getpaseo/protocol/messages";
import { useAppSettings } from "@/hooks/use-settings";
import { useSessionStore } from "@/stores/session-store";
import { selectVisibleRecap, type RecapStreamRow } from "./recap-visibility";

/** The recap to show for an agent, or null. The result keeps its identity while the stream grows. */
export function useVisibleSessionRecap(input: {
  serverId: string;
  agentId: string;
  streamItems: readonly RecapStreamRow[];
  streamHead: readonly RecapStreamRow[] | undefined;
  hasPendingSubmission: boolean;
}): AgentLatestRecap | null {
  const { settings } = useAppSettings();
  const recap = useSessionStore(
    (state) => state.sessions[input.serverId]?.agents.get(input.agentId)?.latestRecap,
  );
  const { streamItems, streamHead, hasPendingSubmission } = input;
  const enabled = settings.sessionRecap.enabled;
  return useMemo(
    () =>
      selectVisibleRecap({
        recap,
        enabled,
        rows: streamHead ? [...streamItems, ...streamHead] : streamItems,
        hasPendingSubmission,
      }),
    [enabled, hasPendingSubmission, recap, streamHead, streamItems],
  );
}
