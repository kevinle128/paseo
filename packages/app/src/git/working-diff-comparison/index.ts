import { useCallback } from "react";
import { create } from "zustand";
import {
  resolveWorkingDiffPickedBaseFromState,
  resolveWorkingDiffScopeFromState,
  selectWorkingDiffBaseInState,
  selectWorkingDiffScopeInState,
  type WorkingDiffCheckoutIdentity,
  type WorkingDiffComparisonState,
  type WorkingDiffScope,
} from "./state";

interface WorkingDiffComparisonStore extends WorkingDiffComparisonState {
  selectScope: (input: WorkingDiffCheckoutIdentity & { scope: WorkingDiffScope }) => void;
  selectBase: (input: WorkingDiffCheckoutIdentity & { baseRef: string }) => void;
}

const useWorkingDiffComparisonStore = create<WorkingDiffComparisonStore>((set) => ({
  overrides: {},
  selectScope: (input) => set((state) => selectWorkingDiffScopeInState(state, input)),
  selectBase: (input) => set((state) => selectWorkingDiffBaseInState(state, input)),
}));

export function useWorkingDiffComparison(input: WorkingDiffCheckoutIdentity): {
  scope: WorkingDiffScope;
  pickedBaseRef: string | undefined;
  selectScope: (scope: WorkingDiffScope) => void;
  selectBase: (baseRef: string) => void;
} {
  const { serverId, workspaceId, cwd } = input;
  const scope = useWorkingDiffComparisonStore((state) =>
    resolveWorkingDiffScopeFromState(state, { serverId, workspaceId, cwd }),
  );
  const pickedBaseRef = useWorkingDiffComparisonStore((state) =>
    resolveWorkingDiffPickedBaseFromState(state, { serverId, workspaceId, cwd }),
  );
  const selectScopeInStore = useWorkingDiffComparisonStore((state) => state.selectScope);
  const selectBaseInStore = useWorkingDiffComparisonStore((state) => state.selectBase);
  const selectScope = useCallback(
    (next: WorkingDiffScope) => selectScopeInStore({ serverId, workspaceId, cwd, scope: next }),
    [cwd, selectScopeInStore, serverId, workspaceId],
  );
  const selectBase = useCallback(
    (baseRef: string) => selectBaseInStore({ serverId, workspaceId, cwd, baseRef }),
    [cwd, selectBaseInStore, serverId, workspaceId],
  );
  return { scope, pickedBaseRef, selectScope, selectBase };
}

export function selectWorkingDiffScope(
  input: WorkingDiffCheckoutIdentity & { scope: WorkingDiffScope },
): void {
  useWorkingDiffComparisonStore.getState().selectScope(input);
}

export function resolveWorkingDiffScope(input: WorkingDiffCheckoutIdentity): WorkingDiffScope {
  return resolveWorkingDiffScopeFromState(useWorkingDiffComparisonStore.getState(), input);
}

export function resetWorkingDiffComparisons(): void {
  useWorkingDiffComparisonStore.setState({ overrides: {} });
}
