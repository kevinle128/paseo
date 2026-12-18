import { normalizeWorkspacePath } from "@/utils/workspace-identity";

/** The compare mode the daemon understands. */
export type WorkingDiffComparison = "uncommitted" | "base" | "all";

/** What the user picks in the Changes scope menu. Each scope resolves to one daemon compare. */
export type WorkingDiffScope = "uncommitted" | "branch";

export const DEFAULT_WORKING_DIFF_SCOPE: WorkingDiffScope = "branch";

export interface WorkingDiffComparisonOverride {
  scope: WorkingDiffScope;
  /** The branch the user picked in the compare picker. Absent means the checkout's own base. */
  baseRef?: string;
}

export interface WorkingDiffComparisonState {
  overrides: Record<string, WorkingDiffComparisonOverride>;
}

export interface WorkingDiffCheckoutIdentity {
  serverId: string;
  workspaceId?: string | null;
  cwd: string;
}

function normalizeCwd(cwd: string): string {
  return normalizeWorkspacePath(cwd) ?? cwd.trim();
}

export function workingDiffComparisonKey(input: WorkingDiffCheckoutIdentity): string {
  const workspaceId = input.workspaceId?.trim();
  const checkout = workspaceId
    ? `workspace=${encodeURIComponent(workspaceId)}`
    : `cwd=${encodeURIComponent(normalizeCwd(input.cwd))}`;
  return `working-diff:server=${encodeURIComponent(input.serverId.trim())}:${checkout}`;
}

export function selectWorkingDiffScopeInState(
  state: WorkingDiffComparisonState,
  input: WorkingDiffCheckoutIdentity & { scope: WorkingDiffScope },
): WorkingDiffComparisonState {
  const key = workingDiffComparisonKey(input);
  return {
    overrides: { ...state.overrides, [key]: { ...state.overrides[key], scope: input.scope } },
  };
}

/** Picking a compare branch always switches the scope to Branch. */
export function selectWorkingDiffBaseInState(
  state: WorkingDiffComparisonState,
  input: WorkingDiffCheckoutIdentity & { baseRef: string },
): WorkingDiffComparisonState {
  return {
    overrides: {
      ...state.overrides,
      [workingDiffComparisonKey(input)]: { scope: "branch", baseRef: input.baseRef },
    },
  };
}

export function resolveWorkingDiffScopeFromState(
  state: WorkingDiffComparisonState,
  input: WorkingDiffCheckoutIdentity,
): WorkingDiffScope {
  return state.overrides[workingDiffComparisonKey(input)]?.scope ?? DEFAULT_WORKING_DIFF_SCOPE;
}

export function resolveWorkingDiffPickedBaseFromState(
  state: WorkingDiffComparisonState,
  input: WorkingDiffCheckoutIdentity,
): string | undefined {
  return state.overrides[workingDiffComparisonKey(input)]?.baseRef;
}

/**
 * The daemon compare for a scope. Branch compares the picked branch with the working tree, so committed and pending edits show together.
 * The base ref is kept for every scope so review drafts and labels stay tied to the same base.
 */
export function resolveWorkingDiffCompare(input: {
  scope: WorkingDiffScope;
  pickedBaseRef?: string;
  checkoutBaseRef?: string;
}): { mode: WorkingDiffComparison; baseRef?: string } {
  const baseRef = input.pickedBaseRef ?? input.checkoutBaseRef;
  return { mode: input.scope === "uncommitted" ? "uncommitted" : "all", baseRef };
}
