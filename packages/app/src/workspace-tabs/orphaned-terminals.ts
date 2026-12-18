/**
 * Terminals whose tabs a layout migration removed while the daemon was not yet reachable.
 * The layout store only records them; the session of each host kills them once it connects,
 * so loading a layout never waits on a confirm dialog or a network call.
 */
const orphanedTerminalIdsByWorkspace = new Map<string, Set<string>>();

export function queueOrphanedTerminals(workspaceKey: string, terminalIds: readonly string[]) {
  if (terminalIds.length === 0) return;
  const queued = orphanedTerminalIdsByWorkspace.get(workspaceKey) ?? new Set<string>();
  for (const terminalId of terminalIds) queued.add(terminalId);
  orphanedTerminalIdsByWorkspace.set(workspaceKey, queued);
}

/** Ids with a kill request on the wire, so two connects never race on one terminal. */
const killsInFlight = new Set<string>();

function queuedTerminalIds(serverId: string): string[] {
  const ids = new Set<string>();
  for (const [workspaceKey, terminalIds] of orphanedTerminalIdsByWorkspace) {
    if (!workspaceKey.startsWith(`${serverId}:`)) continue;
    for (const terminalId of terminalIds) ids.add(terminalId);
  }
  return [...ids].filter((terminalId) => !killsInFlight.has(terminalId));
}

function forgetTerminal(serverId: string, terminalId: string): void {
  for (const [workspaceKey, terminalIds] of orphanedTerminalIdsByWorkspace) {
    if (!workspaceKey.startsWith(`${serverId}:`)) continue;
    terminalIds.delete(terminalId);
    if (terminalIds.size === 0) orphanedTerminalIdsByWorkspace.delete(workspaceKey);
  }
}

function isTerminalGone(error: unknown): boolean {
  return error instanceof Error && /not found/i.test(error.message);
}

/**
 * Kills each queued terminal of the host. A successful answer, or "not found", settles the id.
 * A failed request or an answer with `success: false` leaves it queued, so the next connect
 * tries again. The daemon answers `success: true` for a terminal it no longer has.
 */
export async function killOrphanedTerminals(
  serverId: string,
  client: { killTerminal(terminalId: string): Promise<{ success: boolean }> },
): Promise<void> {
  await Promise.all(
    queuedTerminalIds(serverId).map(async (terminalId) => {
      killsInFlight.add(terminalId);
      try {
        const { success } = await client.killTerminal(terminalId);
        if (success) forgetTerminal(serverId, terminalId);
      } catch (error) {
        if (isTerminalGone(error)) forgetTerminal(serverId, terminalId);
      } finally {
        killsInFlight.delete(terminalId);
      }
    }),
  );
}
