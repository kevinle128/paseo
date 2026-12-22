import { useCallback } from "react";
import { SIDE_CHAT_PARENT_LABEL } from "@getpaseo/protocol/agent-labels";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { supportsSideChat } from "@getpaseo/protocol/provider-manifest";
import { providersSnapshotQueryRoot } from "@/data/providers-snapshot";
import { queryClient } from "@/data/query-client";
import { clearSideChatPending, markSideChatPending } from "@/workspace-tabs/pending-side-chats";
import { collectAllTabs, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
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
  features?: { sideChat?: boolean; sideChatEphemeral?: boolean };
}

/** Why a side chat cannot open from `parent` on this host, or null when it can. */
export function getSideChatBlock(input: {
  parent: Pick<SideChatParent, "provider"> | null;
  serverInfo: SideChatHostInfo | null;
  /** The host's provider snapshot; a custom provider is judged by the provider it extends. */
  providerEntries?: ReadonlyArray<{ provider: string; extends?: string }>;
}): SideChatBlock | null {
  if (!input.parent) return "no_agent";
  // COMPAT(sideChat): added in v0.20.3, remove gate after 2027-06-20.
  // COMPAT(sideChatEphemeral): added in v0.20.3, remove gate after 2027-06-21. A host without it
  // keeps side chat history and ignores the client's agent id.
  const features = input.serverInfo?.features;
  if (features?.sideChat !== true || features.sideChatEphemeral !== true) return "unsupported_host";
  const extendsOf = (provider: string) =>
    input.providerEntries?.find((entry) => entry.provider === provider)?.extends;
  return supportsSideChat(input.parent.provider, extendsOf) ? null : "unsupported_provider";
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

function hasTab(workspaceKey: string, tabId: string): boolean {
  const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[workspaceKey];
  return layout ? collectAllTabs(layout.root).some((tab) => tab.tabId === tabId) : false;
}

function readProviderEntries(serverId: string) {
  return queryClient
    .getQueriesData<{ entries?: ProviderSnapshotEntry[] }>({
      queryKey: providersSnapshotQueryRoot(serverId),
    })
    .flatMap(([, data]) => data?.entries ?? []);
}

/** Opens a side chat from `parent` and shows it in the Side panel. Throws when it cannot open. */
export function useStartSideChat(serverId: string) {
  const client = useHostRuntimeClient(serverId);
  const serverInfo = useSessionStore((state) => state.sessions[serverId]?.serverInfo ?? null);
  return useCallback(
    async (input: { parent: SideChatParent | null; initialPrompt?: string }) => {
      const block = getSideChatBlock({
        parent: input.parent,
        serverInfo,
        providerEntries: readProviderEntries(serverId),
      });
      if (block || !input.parent) throw new Error(sideChatBlockMessage(block ?? "no_agent"));
      if (!client) throw new Error(i18n.t("common.errors.daemonClientUnavailable"));
      // The tab opens with an id the daemon will use, so it shows at once and the chat fills it.
      const agentId = crypto.randomUUID();
      const workspaceKey = buildWorkspaceTabPersistenceKey({
        serverId,
        workspaceId: input.parent.workspaceId,
      });
      markSideChatPending(agentId);
      const tabId = openWorkspaceSideChat({
        workspaceKey,
        agentId,
        workspaceId: input.parent.workspaceId,
      });
      try {
        await client.createSideChat(input.parent.agentId, {
          initialPrompt: input.initialPrompt,
          agentId,
        });
      } catch (error) {
        if (workspaceKey && tabId) useWorkspaceLayoutStore.getState().closeTab(workspaceKey, tabId);
        throw error;
      } finally {
        clearSideChatPending(agentId);
      }
      // Closed while it was being created: the close had nothing to delete yet.
      if (workspaceKey && tabId && !hasTab(workspaceKey, tabId)) {
        await client.deleteAgent(agentId).catch(() => undefined);
      }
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
