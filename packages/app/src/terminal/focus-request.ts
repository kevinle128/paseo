import { create } from "zustand";

interface TerminalFocusRequestState {
  /** Counts the focus requests per terminal; a mounted pane focuses its terminal when it grows. */
  countByTerminalId: Record<string, number>;
  requestTerminalFocus: (terminalId: string) => void;
}

export const useTerminalFocusRequestStore = create<TerminalFocusRequestState>((set) => ({
  countByTerminalId: {},
  requestTerminalFocus: (terminalId) =>
    set((state) => ({
      countByTerminalId: {
        ...state.countByTerminalId,
        [terminalId]: (state.countByTerminalId[terminalId] ?? 0) + 1,
      },
    })),
}));

export function useTerminalFocusRequestCount(terminalId: string): number {
  return useTerminalFocusRequestStore((state) => state.countByTerminalId[terminalId] ?? 0);
}
