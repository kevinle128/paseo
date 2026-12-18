import type { DiffEndpoint } from "@getpaseo/protocol/messages";
import { normalizeWorkspacePath } from "@/utils/workspace-identity";

/**
 * The compare the daemon runs. The first three are the legacy checkout modes. The rest need a host
 * that advertises `diffScopes`. `commit` and `rootCommit` carry the commit sha in `baseRef`.
 */
export type WorkingDiffComparison =
  | "uncommitted"
  | "base"
  | "all"
  | "staged"
  | "unstaged"
  | "commit"
  | "rootCommit"
  | "lastTurn"
  | "lastTurnLive";

const WORKING_DIFF_COMPARISONS: ReadonlySet<string> = new Set<WorkingDiffComparison>([
  "uncommitted",
  "base",
  "all",
  "staged",
  "unstaged",
  "commit",
  "rootCommit",
  "lastTurn",
  "lastTurnLive",
]);

export function isWorkingDiffComparison(value: unknown): value is WorkingDiffComparison {
  return typeof value === "string" && WORKING_DIFF_COMPARISONS.has(value);
}

/** What the user picks in the Changes scope menu. Each scope resolves to one daemon compare. */
export type WorkingDiffScope =
  | "lastTurn"
  | "uncommitted"
  | "unstaged"
  | "staged"
  | "commit"
  | "branch";

/** The commit a Committed scope shows. A root commit has no parent to compare against. */
export interface WorkingDiffCommit {
  sha: string;
  root: boolean;
}

/** Modes a daemon without `diffScopes` cannot run. */
export function requiresDiffScopes(mode: WorkingDiffComparison): boolean {
  return mode === "staged" || mode === "unstaged" || mode === "commit" || mode === "rootCommit";
}

/** Modes that read the turn snapshot refs, which only a host that advertises `diffLastTurn` writes. */
export function requiresDiffLastTurn(mode: WorkingDiffComparison): boolean {
  return mode === "lastTurn" || mode === "lastTurnLive";
}

/** Modes that need a ref in `baseRef` before the daemon can run them. Last Turn carries the agent id. */
export function requiresBaseRef(mode: WorkingDiffComparison): boolean {
  return (
    mode === "base" ||
    mode === "all" ||
    mode === "commit" ||
    mode === "rootCommit" ||
    requiresDiffLastTurn(mode)
  );
}

export const DEFAULT_WORKING_DIFF_SCOPE: WorkingDiffScope = "branch";

export interface WorkingDiffComparisonOverride {
  scope: WorkingDiffScope;
  /** The branch the user picked in the compare picker. Absent means the checkout's own base. */
  baseRef?: string;
  /** The commit picked in the Committed menu. Kept so Committed returns to the same commit. */
  commit?: WorkingDiffCommit;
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

export function selectWorkingDiffCommitInState(
  state: WorkingDiffComparisonState,
  input: WorkingDiffCheckoutIdentity & { commit: WorkingDiffCommit },
): WorkingDiffComparisonState {
  const key = workingDiffComparisonKey(input);
  return {
    overrides: {
      ...state.overrides,
      [key]: { ...state.overrides[key], scope: "commit", commit: input.commit },
    },
  };
}

export function resolveWorkingDiffCommitFromState(
  state: WorkingDiffComparisonState,
  input: WorkingDiffCheckoutIdentity,
): WorkingDiffCommit | undefined {
  return state.overrides[workingDiffComparisonKey(input)]?.commit;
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
 * The branch Branch compares with: the one the user picked, else the repo's default branch. The
 * checkout's own base is only a fallback for a repo that reports no default branch.
 */
export function resolveWorkingDiffBaseRef(input: {
  pickedBaseRef?: string;
  defaultBaseRef?: string | null;
  checkoutBaseRef?: string;
}): string | undefined {
  return input.pickedBaseRef ?? input.defaultBaseRef ?? input.checkoutBaseRef;
}

/**
 * The daemon compare for a scope. Branch compares the picked branch with the working tree, so committed and pending edits show together.
 * `baseRef` is what the compare itself needs: the branch (kept for every scope so review drafts stay
 * tied to the same base), or the commit sha for a Committed scope.
 */
export function resolveWorkingDiffCompare(input: {
  scope: WorkingDiffScope;
  pickedBaseRef?: string;
  defaultBaseRef?: string | null;
  checkoutBaseRef?: string;
  commit?: WorkingDiffCommit;
  /** The agent selected in the focused Main pane, and whether its turn is still running. */
  lastTurn?: { agentId: string; running: boolean };
}): { mode: WorkingDiffComparison; baseRef?: string } {
  const baseRef = resolveWorkingDiffBaseRef(input);
  switch (input.scope) {
    case "lastTurn":
      return {
        mode: input.lastTurn?.running ? "lastTurnLive" : "lastTurn",
        baseRef: input.lastTurn?.agentId,
      };
    case "uncommitted":
    case "unstaged":
    case "staged":
      return { mode: input.scope, baseRef };
    case "commit":
      if (input.commit) {
        return {
          mode: input.commit.root ? "rootCommit" : "commit",
          baseRef: input.commit.sha,
        };
      }
      return { mode: "all", baseRef };
    case "branch":
      return { mode: "all", baseRef };
  }
}

/**
 * The endpoint pair a compare runs on `diff.subscribe`, or null while it lacks its ref.
 * The index endpoint is read from a private snapshot on the daemon, so no scope writes the real index.
 * A merge commit compares against its first parent.
 */
export function turnSnapshotRef(agentId: string, side: "start" | "end"): string {
  return `refs/paseo/turns/${agentId}/${side}`;
}

export function resolveWorkingDiffEndpoints(input: {
  mode: WorkingDiffComparison;
  baseRef?: string;
}): { base: DiffEndpoint; head: DiffEndpoint; mergeBase: boolean } | null {
  const { mode, baseRef } = input;
  if (requiresBaseRef(mode) && !baseRef) return null;
  switch (mode) {
    case "uncommitted":
      return { base: { kind: "rev", rev: "HEAD" }, head: { kind: "worktree" }, mergeBase: false };
    case "base":
      return {
        base: { kind: "rev", rev: baseRef as string },
        head: { kind: "rev", rev: "HEAD" },
        mergeBase: true,
      };
    case "all":
      return {
        base: { kind: "rev", rev: baseRef as string },
        head: { kind: "worktree" },
        mergeBase: true,
      };
    case "staged":
      return { base: { kind: "rev", rev: "HEAD" }, head: { kind: "index" }, mergeBase: false };
    case "unstaged":
      return { base: { kind: "index" }, head: { kind: "worktree" }, mergeBase: false };
    case "commit":
      return {
        base: { kind: "rev", rev: `${baseRef}^1` },
        head: { kind: "rev", rev: baseRef as string },
        mergeBase: false,
      };
    case "lastTurn":
      return {
        base: { kind: "rev", rev: turnSnapshotRef(baseRef as string, "start") },
        head: { kind: "rev", rev: turnSnapshotRef(baseRef as string, "end") },
        mergeBase: false,
      };
    case "lastTurnLive":
      return {
        base: { kind: "rev", rev: turnSnapshotRef(baseRef as string, "start") },
        head: { kind: "worktree" },
        mergeBase: false,
      };
    case "rootCommit":
      return {
        base: { kind: "empty" },
        head: { kind: "rev", rev: baseRef as string },
        mergeBase: false,
      };
  }
}
