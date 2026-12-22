import { create } from "zustand";

interface PendingSideChatsState {
  agentIds: ReadonlySet<string>;
}

/** Side chats whose tab is open while the daemon is still creating the agent. */
export const usePendingSideChats = create<PendingSideChatsState>(() => ({
  agentIds: new Set<string>(),
}));

export function markSideChatPending(agentId: string): void {
  usePendingSideChats.setState((state) => ({ agentIds: new Set(state.agentIds).add(agentId) }));
}

export function clearSideChatPending(agentId: string): void {
  usePendingSideChats.setState((state) => {
    const next = new Set(state.agentIds);
    next.delete(agentId);
    return { agentIds: next };
  });
}
