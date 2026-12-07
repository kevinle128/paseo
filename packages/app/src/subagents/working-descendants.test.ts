import { describe, expect, it } from "vitest";
import type { Agent } from "@/stores/session-store";
import {
  backgroundWorkWithDescendants,
  hasWorkingDescendant,
  indexChildrenByParent,
  selectHasWorkingDescendantCached,
} from "./working-descendants";

function agent(id: string, overrides: Partial<Agent> = {}): Agent {
  return {
    serverId: "server-1",
    id,
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    labels: {},
    parentAgentId: null,
    archivedAt: null,
    ...overrides,
  } as Agent;
}

const address = (agentId: string) => ({ serverId: "server-1", agentId });

describe("working descendants", () => {
  it("finds a working descendant through an idle intermediate", () => {
    const index = indexChildrenByParent([
      agent("lead"),
      agent("mid", { parentAgentId: "lead" }),
      agent("worker", { parentAgentId: "mid", backgroundWork: { count: 1 } }),
    ]);

    expect(hasWorkingDescendant(index, address("lead"))).toBe(true);
    expect(hasWorkingDescendant(index, address("worker"))).toBe(false);
  });

  it("stops at a workspace boundary when asked to stay within one workspace", () => {
    const index = indexChildrenByParent([
      agent("lead", { workspaceId: "a" }),
      agent("worker", { parentAgentId: "lead", workspaceId: "b", status: "running" }),
    ]);

    expect(hasWorkingDescendant(index, address("lead"), "a")).toBe(false);
    expect(hasWorkingDescendant(index, address("lead"))).toBe(true);
  });

  it("terminates on a parent cycle", () => {
    const index = indexChildrenByParent([
      agent("a", { parentAgentId: "b" }),
      agent("b", { parentAgentId: "a" }),
    ]);

    expect(hasWorkingDescendant(index, address("a"))).toBe(false);
  });

  it("keeps real background work counts and only adds one for a working descendant", () => {
    expect(backgroundWorkWithDescendants({ count: 3 }, true)).toEqual({ count: 3 });
    expect(backgroundWorkWithDescendants(undefined, true)).toEqual({ count: 1 });
    expect(backgroundWorkWithDescendants(undefined, false)).toBeUndefined();
  });

  it("recomputes the cached answer only when an agent map changes", () => {
    const lead = agent("lead");
    const idleMap = new Map([[lead.id, lead]]);
    const sessions = { "server-1": { agents: idleMap as ReadonlyMap<string, Agent> } };
    expect(selectHasWorkingDescendantCached(sessions, address("lead"))).toBe(false);

    const worker = agent("worker", { parentAgentId: "lead", status: "running" });
    const next = new Map([...idleMap, [worker.id, worker]]);
    expect(
      selectHasWorkingDescendantCached({ "server-1": { agents: next } }, address("lead")),
    ).toBe(true);
  });
});
