import { describe, expect, it } from "vitest";
import {
  resolveWorkingDiffBaseRef,
  resolveWorkingDiffCommitFromState,
  resolveWorkingDiffCompare,
  resolveWorkingDiffEndpoints,
  resolveWorkingDiffPickedBaseFromState,
  resolveWorkingDiffScopeFromState,
  selectWorkingDiffBaseInState,
  selectWorkingDiffCommitInState,
  selectWorkingDiffScopeInState,
  type WorkingDiffComparisonState,
  workingDiffComparisonKey,
} from "./state";

const checkout = { serverId: "server-1", workspaceId: "workspace-1", cwd: "/repo" };

function emptyState(): WorkingDiffComparisonState {
  return { overrides: {} };
}

describe("working diff comparison", () => {
  it("scopes selection to the workspace checkout rather than a panel", () => {
    expect(workingDiffComparisonKey(checkout)).toBe(
      "working-diff:server=server-1:workspace=workspace-1",
    );
    expect(workingDiffComparisonKey({ ...checkout, workspaceId: "workspace-2" })).not.toBe(
      workingDiffComparisonKey(checkout),
    );
    expect(workingDiffComparisonKey({ ...checkout, workspaceId: null, cwd: "/repo/" })).toBe(
      "working-diff:server=server-1:cwd=%2Frepo",
    );
    expect(workingDiffComparisonKey({ ...checkout, workspaceId: null, cwd: "f:\\repo" })).toBe(
      workingDiffComparisonKey({ ...checkout, workspaceId: null, cwd: "F:/repo/" }),
    );
    expect(workingDiffComparisonKey({ ...checkout, workspaceId: null, cwd: "c:\\" })).toBe(
      "working-diff:server=server-1:cwd=C%3A%2F",
    );
  });

  it("starts on the Branch scope with no picked branch", () => {
    expect(resolveWorkingDiffScopeFromState(emptyState(), checkout)).toBe("branch");
    expect(resolveWorkingDiffPickedBaseFromState(emptyState(), checkout)).toBeUndefined();
  });

  it.each(["branch", "uncommitted"] as const)("keeps the selected %s scope", (scope) => {
    const selected = selectWorkingDiffScopeInState(emptyState(), { ...checkout, scope });
    expect(resolveWorkingDiffScopeFromState(selected, checkout)).toBe(scope);
    expect(resolveWorkingDiffScopeFromState(selected, { ...checkout, workspaceId: "other" })).toBe(
      "branch",
    );
  });

  it("switches to the Branch scope when a compare branch is picked", () => {
    const uncommitted = selectWorkingDiffScopeInState(emptyState(), {
      ...checkout,
      scope: "uncommitted",
    });
    const picked = selectWorkingDiffBaseInState(uncommitted, {
      ...checkout,
      baseRef: "refs/remotes/origin/develop",
    });
    expect(resolveWorkingDiffScopeFromState(picked, checkout)).toBe("branch");
    expect(resolveWorkingDiffPickedBaseFromState(picked, checkout)).toBe(
      "refs/remotes/origin/develop",
    );
  });

  it("keeps the picked branch when the scope changes", () => {
    const picked = selectWorkingDiffBaseInState(emptyState(), { ...checkout, baseRef: "develop" });
    const uncommitted = selectWorkingDiffScopeInState(picked, {
      ...checkout,
      scope: "uncommitted",
    });
    expect(resolveWorkingDiffScopeFromState(uncommitted, checkout)).toBe("uncommitted");
    expect(resolveWorkingDiffPickedBaseFromState(uncommitted, checkout)).toBe("develop");
  });

  it("resolves each scope to a daemon compare", () => {
    expect(
      resolveWorkingDiffCompare({ scope: "uncommitted", checkoutBaseRef: "origin/main" }),
    ).toEqual({ mode: "uncommitted", baseRef: "origin/main" });
    expect(
      resolveWorkingDiffCompare({
        scope: "branch",
        pickedBaseRef: "develop",
        checkoutBaseRef: "origin/main",
      }),
    ).toEqual({ mode: "all", baseRef: "develop" });
    expect(resolveWorkingDiffCompare({ scope: "branch", checkoutBaseRef: "origin/main" })).toEqual({
      mode: "all",
      baseRef: "origin/main",
    });
  });

  it("resolves staged, unstaged and commit scopes to their own compares", () => {
    expect(resolveWorkingDiffCompare({ scope: "staged", checkoutBaseRef: "origin/main" })).toEqual({
      mode: "staged",
      baseRef: "origin/main",
    });
    expect(resolveWorkingDiffCompare({ scope: "unstaged" })).toEqual({ mode: "unstaged" });
    expect(
      resolveWorkingDiffCompare({
        scope: "commit",
        checkoutBaseRef: "origin/main",
        commit: { sha: "abc", root: false },
      }),
    ).toEqual({ mode: "commit", baseRef: "abc" });
    expect(
      resolveWorkingDiffCompare({ scope: "commit", commit: { sha: "abc", root: true } }),
    ).toEqual({ mode: "rootCommit", baseRef: "abc" });
  });

  it("remembers the picked commit and switches to the Committed scope", () => {
    const picked = selectWorkingDiffCommitInState(emptyState(), {
      ...checkout,
      commit: { sha: "abc", root: false },
    });
    expect(resolveWorkingDiffScopeFromState(picked, checkout)).toBe("commit");
    expect(resolveWorkingDiffCommitFromState(picked, checkout)).toEqual({
      sha: "abc",
      root: false,
    });
    const back = selectWorkingDiffScopeInState(picked, { ...checkout, scope: "branch" });
    expect(resolveWorkingDiffCommitFromState(back, checkout)).toEqual({ sha: "abc", root: false });
  });

  it("maps each compare to the endpoints the daemon diffs", () => {
    expect(resolveWorkingDiffEndpoints({ mode: "uncommitted" })).toEqual({
      base: { kind: "rev", rev: "HEAD" },
      head: { kind: "worktree" },
      mergeBase: false,
    });
    expect(resolveWorkingDiffEndpoints({ mode: "all", baseRef: "main" })).toEqual({
      base: { kind: "rev", rev: "main" },
      head: { kind: "worktree" },
      mergeBase: true,
    });
    expect(resolveWorkingDiffEndpoints({ mode: "base", baseRef: "main" })).toEqual({
      base: { kind: "rev", rev: "main" },
      head: { kind: "rev", rev: "HEAD" },
      mergeBase: true,
    });
    expect(resolveWorkingDiffEndpoints({ mode: "staged" })).toEqual({
      base: { kind: "rev", rev: "HEAD" },
      head: { kind: "index" },
      mergeBase: false,
    });
    expect(resolveWorkingDiffEndpoints({ mode: "unstaged" })).toEqual({
      base: { kind: "index" },
      head: { kind: "worktree" },
      mergeBase: false,
    });
    expect(resolveWorkingDiffEndpoints({ mode: "commit", baseRef: "abc" })).toEqual({
      base: { kind: "rev", rev: "abc^1" },
      head: { kind: "rev", rev: "abc" },
      mergeBase: false,
    });
    expect(resolveWorkingDiffEndpoints({ mode: "rootCommit", baseRef: "abc" })).toEqual({
      base: { kind: "empty" },
      head: { kind: "rev", rev: "abc" },
      mergeBase: false,
    });
  });

  it("waits for a ref before it resolves endpoints that need one", () => {
    expect(resolveWorkingDiffEndpoints({ mode: "all" })).toBeNull();
    expect(resolveWorkingDiffEndpoints({ mode: "commit" })).toBeNull();
  });

  it("compares the turn snapshots of the selected agent, live while the turn runs", () => {
    const finished = resolveWorkingDiffCompare({
      scope: "lastTurn",
      lastTurn: { agentId: "agent-1", running: false },
    });
    expect(finished).toEqual({ mode: "lastTurn", baseRef: "agent-1" });
    expect(resolveWorkingDiffEndpoints(finished)).toEqual({
      base: { kind: "rev", rev: "refs/paseo/turns/agent-1/start" },
      head: { kind: "rev", rev: "refs/paseo/turns/agent-1/end" },
      mergeBase: false,
    });
    const running = resolveWorkingDiffCompare({
      scope: "lastTurn",
      lastTurn: { agentId: "agent-1", running: true },
    });
    expect(running.mode).toBe("lastTurnLive");
    expect(resolveWorkingDiffEndpoints(running)?.head).toEqual({ kind: "worktree" });
  });

  it("changes the compare when another agent is selected, and waits when none is", () => {
    const first = resolveWorkingDiffCompare({
      scope: "lastTurn",
      lastTurn: { agentId: "agent-1", running: false },
    });
    const second = resolveWorkingDiffCompare({
      scope: "lastTurn",
      lastTurn: { agentId: "agent-2", running: false },
    });
    expect(second.baseRef).not.toBe(first.baseRef);
    expect(
      resolveWorkingDiffEndpoints(resolveWorkingDiffCompare({ scope: "lastTurn" })),
    ).toBeNull();
  });

  it("compares with the repo's default branch until a branch is picked", () => {
    const refs = { defaultBaseRef: "origin/main", checkoutBaseRef: "origin/feature-base" };
    expect(resolveWorkingDiffBaseRef(refs)).toBe("origin/main");
    expect(resolveWorkingDiffBaseRef({ ...refs, pickedBaseRef: "origin/develop" })).toBe(
      "origin/develop",
    );
    expect(resolveWorkingDiffBaseRef({ ...refs, defaultBaseRef: null })).toBe(
      "origin/feature-base",
    );
    expect(resolveWorkingDiffCompare({ scope: "branch", ...refs })).toEqual({
      mode: "all",
      baseRef: "origin/main",
    });
  });
});
