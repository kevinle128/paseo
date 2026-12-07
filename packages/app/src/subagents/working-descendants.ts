import type { AgentAddress } from "@getpaseo/protocol/addresses";
import { getParentAddressFromLabels } from "@getpaseo/protocol/agent-labels";
import type { Agent } from "@/stores/session-store";

// Lifecycle status stays literal (a parent is idle when its own turn is idle). Every status mark
// reads this module to show the parent as working while it waits on a descendant, the same way it
// shows a parent with background work.
export type ChildrenByParent = ReadonlyMap<string, readonly Agent[]>;

type SessionAgents = Record<string, { agents: ReadonlyMap<string, Agent> }>;

const NO_PENDING_ARCHIVE: ReadonlySet<string> = new Set();
const ONE_WORKING_DESCENDANT = { count: 1 } as const;

export function agentKey(serverId: string, agentId: string): string {
  return `${serverId}:${agentId}`;
}

function parentAddressOf(agent: Agent): AgentAddress | null {
  const fromLabels = getParentAddressFromLabels(agent.labels, agent.serverId);
  if (fromLabels) return fromLabels;
  return agent.parentAgentId ? { serverId: agent.serverId, agentId: agent.parentAgentId } : null;
}

// Parent links cross sessions, so one index over every agent resolves descendants at any depth.
// Archived agents are gone from the user's view; a running background-hidden child is not, because
// its parent is still waiting on it.
export function indexChildrenByParent(
  agents: Iterable<Agent>,
  pendingArchiveIds: ReadonlySet<string> = NO_PENDING_ARCHIVE,
): ChildrenByParent {
  const index = new Map<string, Agent[]>();
  for (const agent of agents) {
    const parent = parentAddressOf(agent);
    if (!parent || agent.archivedAt || pendingArchiveIds.has(agentKey(agent.serverId, agent.id)))
      continue;
    const key = agentKey(parent.serverId, parent.agentId);
    const siblings = index.get(key);
    if (siblings) siblings.push(agent);
    else index.set(key, [agent]);
  }
  return index;
}

function* agentsOf(sessions: SessionAgents): Generator<Agent> {
  for (const session of Object.values(sessions)) yield* session.agents.values();
}

export function indexChildrenBySessions(
  sessions: SessionAgents,
  pendingArchiveIds?: ReadonlySet<string>,
): ChildrenByParent {
  return indexChildrenByParent(agentsOf(sessions), pendingArchiveIds);
}

function isAgentWorking(agent: Agent): boolean {
  return (
    agent.status === "running" ||
    agent.turn.phase === "open" ||
    (agent.backgroundWork?.count ?? 0) > 0
  );
}

// The server's workspace rule: background agents report to their creator, and only a running
// status or background work counts, so an open turn alone does not.
function isAgentWorkingForWorkspace(agent: Agent): boolean {
  return agent.status === "running" || (agent.backgroundWork?.count ?? 0) > 0;
}

/**
 * Only running propagates: a failed or finished descendant stays in its own parent's track.
 * `withinWorkspaceId` switches to the server's workspace rule, so the sidebar fallback agrees with
 * the server: the walk stays in that workspace (a cross-workspace subagent counts toward its own),
 * skips background agents, and ignores an open turn. Without it, a background-hidden child and an
 * open turn still count, because the parent is waiting on them. The visited set guards against
 * label cycles.
 */
export function hasWorkingDescendant(
  index: ChildrenByParent,
  address: AgentAddress,
  withinWorkspaceId?: string | null,
): boolean {
  const start = agentKey(address.serverId, address.agentId);
  const visited = new Set([start]);
  const pending = [start];
  const isWorking = withinWorkspaceId ? isAgentWorkingForWorkspace : isAgentWorking;
  while (pending.length > 0) {
    for (const child of index.get(pending.pop() as string) ?? []) {
      if (withinWorkspaceId && (child.workspaceId !== withinWorkspaceId || child.background))
        continue;
      if (isWorking(child)) return true;
      const childKey = agentKey(child.serverId, child.id);
      if (visited.has(childKey)) continue;
      visited.add(childKey);
      pending.push(childKey);
    }
  }
  return false;
}

/** A working descendant reads exactly like one unit of provider background work. */
export function backgroundWorkWithDescendants(
  backgroundWork: Agent["backgroundWork"],
  descendantWorking: boolean | undefined,
): Agent["backgroundWork"] {
  return descendantWorking && (backgroundWork?.count ?? 0) === 0
    ? ONE_WORKING_DESCENDANT
    : backgroundWork;
}

// Status selectors run on every store update, including every stream tick, which leaves the
// agent maps untouched. One index per set of map identities makes a tick cost a handful of
// identity checks instead of a walk over every agent.
let cachedMaps: ReadonlyMap<string, Agent>[] = [];
let cachedIndex: ChildrenByParent = new Map();

export function selectHasWorkingDescendantCached(
  sessions: SessionAgents,
  address: AgentAddress,
): boolean {
  const maps = Object.values(sessions).map((session) => session.agents);
  if (maps.length !== cachedMaps.length || maps.some((map, i) => map !== cachedMaps[i])) {
    cachedIndex = indexChildrenBySessions(sessions);
    cachedMaps = maps;
  }
  return hasWorkingDescendant(cachedIndex, address);
}
