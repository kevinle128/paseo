import { useCallback } from "react";
import { SIDE_CHAT_PARENT_LABEL } from "@getpaseo/protocol/agent-labels";
import { supportsSideChat } from "@getpaseo/protocol/provider-manifest";
import { i18n } from "@/i18n/i18next";
import { resolveAgentLabel } from "@/panels/tab-labels";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { openWorkspaceSideChat } from "@/workspace-tabs/open-supporting-view";

/** The agent a side chat is opened from. */
export interface SideChatParent {
  agentId: string;
  provider: string;
  workspaceId: string;
}

export type SideChatBlock = "no_agent" | "unsupported_provider" | "unsupported_host";

interface SideChatHostInfo {
  features?: { sideChat?: boolean };
}

/** Why a side chat cannot open from `parent` on this host, or null when it can. */
export function getSideChatBlock(input: {
  parent: Pick<SideChatParent, "provider"> | null;
  serverInfo: SideChatHostInfo | null;
}): SideChatBlock | null {
  if (!input.parent) return "no_agent";
  // COMPAT(sideChat): added in v0.20.3, remove gate after 2027-06-20.
  if (input.serverInfo?.features?.sideChat !== true) return "unsupported_host";
  return supportsSideChat(input.parent.provider) ? null : "unsupported_provider";
}

const BLOCK_MESSAGE_KEYS = {
  no_agent: "workspace.tabs.launcher.sideChatNoAgent",
  unsupported_provider: "workspace.tabs.launcher.sideChatUnsupportedProvider",
  unsupported_host: "workspace.tabs.launcher.sideChatUpdateHost",
} as const satisfies Record<SideChatBlock, string>;

export function sideChatBlockMessage(block: SideChatBlock): string {
  return i18n.t(BLOCK_MESSAGE_KEYS[block]);
}

function formatClockTime(date: Date): string {
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

/**
 * `Side · <parent title> · <HH:MM>` until the side agent has a name of its own, then that name.
 * `createdAt` is when the side chat opened.
 */
export function resolveSideChatTitle(input: {
  title: string | null | undefined;
  parentTitle: string | null | undefined;
  createdAt: Date | null | undefined;
}): string {
  const own = resolveAgentLabel(input.title);
  if (own) return own;
  const time = formatClockTime(input.createdAt ?? new Date());
  const parent = resolveAgentLabel(input.parentTitle);
  return parent
    ? i18n.t("workspace.tabs.sideChatTab.title", { parent, time })
    : i18n.t("workspace.tabs.sideChatTab.titleWithoutParent", { time });
}

type SessionState = ReturnType<typeof useSessionStore.getState>;

function readAgent(state: SessionState, serverId: string, agentId: string): Agent | null {
  const session = state.sessions[serverId];
  return session?.agents.get(agentId) ?? session?.agentDetails.get(agentId) ?? null;
}

/** The side chat tab's title, from what the client already holds. */
export function selectSideChatTitle(
  state: SessionState,
  serverId: string,
  agentId: string,
): string {
  const agent = readAgent(state, serverId, agentId);
  const parentId = agent?.labels[SIDE_CHAT_PARENT_LABEL];
  return resolveSideChatTitle({
    title: agent?.title,
    parentTitle: parentId ? readAgent(state, serverId, parentId)?.title : null,
    createdAt: agent?.createdAt,
  });
}

export function readSideChatTitle(serverId: string, agentId: string): string {
  return selectSideChatTitle(useSessionStore.getState(), serverId, agentId);
}

/** Opens a side chat from `parent` and shows it in the Side panel. Throws when it cannot open. */
export function useStartSideChat(serverId: string) {
  const client = useHostRuntimeClient(serverId);
  const serverInfo = useSessionStore((state) => state.sessions[serverId]?.serverInfo ?? null);
  return useCallback(
    async (input: { parent: SideChatParent | null; initialPrompt?: string }) => {
      const block = getSideChatBlock({ parent: input.parent, serverInfo });
      if (block || !input.parent) throw new Error(sideChatBlockMessage(block ?? "no_agent"));
      if (!client) throw new Error(i18n.t("common.errors.daemonClientUnavailable"));
      const { agentId } = await client.createSideChat(input.parent.agentId, {
        initialPrompt: input.initialPrompt,
      });
      openWorkspaceSideChat({
        workspaceKey: buildWorkspaceTabPersistenceKey({
          serverId,
          workspaceId: input.parent.workspaceId,
        }),
        agentId,
        workspaceId: input.parent.workspaceId,
      });
    },
    [client, serverId, serverInfo],
  );
}

/** What follows `/side`: a question for the first message, or nothing. */
export function parseSideCommandArguments(text: string): string | undefined {
  const question = text
    .trim()
    .replace(/^\/side\b/, "")
    .trim();
  return question || undefined;
}
