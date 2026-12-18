import { describe, expect, it } from "vitest";
import {
  resolveWorkingDiffCompare,
  resolveWorkingDiffPickedBaseFromState,
  resolveWorkingDiffScopeFromState,
  selectWorkingDiffBaseInState,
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
});
