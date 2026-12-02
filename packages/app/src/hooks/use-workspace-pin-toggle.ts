import { useCallback, useMemo } from "react";
import { useSidebarWorkspacePinController } from "@/hooks/use-sidebar-workspace-pin";
import { useHostFeature } from "@/runtime/host-features";
import { useWorkspaceFields } from "@/stores/session-store-hooks";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";

export interface WorkspacePinToggle {
  isPinned: boolean;
  toggle: () => void;
}

/** Pin state and toggle for one workspace, or null when it is gone or its host cannot pin. */
export function useWorkspacePinToggle(
  serverId: string | null,
  workspaceId: string | null,
): WorkspacePinToggle | null {
  // Narrow projection so pin state changes don't re-render on every gitRuntime/diffStat tick.
  //
  // `id` is projected rather than reusing the caller's id: a route carries an opaque workspace id
  // that is not guaranteed to equal the descriptor id (that is why `selectWorkspace` resolves it
  // through `resolveWorkspaceMapKeyByIdentity`). The RPC and the in-flight key both need the
  // descriptor id, so that sidebar rows, tab menus and the shortcut agree on one identity.
  const fields = useWorkspaceFields(serverId, workspaceId, (workspace) => ({
    id: workspace.id,
    pinnedAt: workspace.pinnedAt ?? null,
  }));
  const canPin = useHostFeature(serverId, "workspacePinning");
  const togglePin = useSidebarWorkspacePinController();
  const pinnedAt = fields?.pinnedAt ?? null;
  const descriptorId = fields?.id ?? null;
  const workspaceKey =
    serverId && descriptorId
      ? buildWorkspaceTabPersistenceKey({ serverId, workspaceId: descriptorId })
      : null;

  const toggle = useCallback(() => {
    if (!serverId || !descriptorId || !workspaceKey) {
      return;
    }
    togglePin({ serverId, workspaceId: descriptorId, workspaceKey, pinnedAt });
  }, [descriptorId, pinnedAt, serverId, togglePin, workspaceKey]);

  const isPinned = pinnedAt !== null;
  const available = canPin && workspaceKey !== null;
  return useMemo(() => (available ? { isPinned, toggle } : null), [available, isPinned, toggle]);
}
