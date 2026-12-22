import { useTranslation } from "react-i18next";
import invariant from "tiny-invariant";
import { AgentEmbed, type EmbeddedComposer } from "@/agent-embed";
import { LoadingState } from "@/components/ui/loading-state";
import { useAgentDescriptor } from "@/agent-presentation";
import { usePaneContext } from "@/panels/pane-context";
import { definePanel, type PanelDescriptor } from "@/panels/panel-registry";
import { useSessionStore } from "@/stores/session-store";
import { usePendingSideChats } from "@/workspace-tabs/pending-side-chats";
import { selectSideChatTitle } from "@/workspace-tabs/side-chat";

// Defined once so the embed's memoized surface does not change on every render.
const SIDE_CHAT_COMPOSER: EmbeddedComposer = {
  inputMode: "chat",
  placeholder: undefined,
  autoFocus: true,
};

function useSideChatDescriptor(
  target: { kind: "side_chat"; agentId: string; workspaceId: string },
  context: { serverId: string; workspaceId: string; tabId: string },
): PanelDescriptor {
  const { t } = useTranslation();
  // The agent's status and provider icon are the side agent's own.
  const agent = useAgentDescriptor({ kind: "agent", agentId: target.agentId }, context);
  const label = useSessionStore((state) =>
    selectSideChatTitle(state, context.serverId, target.agentId),
  );
  return {
    ...agent,
    label,
    tooltip: label,
    subtitle: t("workspace.tabs.launcher.sideChat"),
    titleState: "ready",
  };
}

function SideChatPanel() {
  const { serverId, target } = usePaneContext();
  invariant(target.kind === "side_chat", "SideChatPanel requires a side chat target");
  const isPending = usePendingSideChats((state) => state.agentIds.has(target.agentId));
  if (isPending) return <LoadingState testID="side-chat-pending" />;
  return (
    <AgentEmbed
      serverId={serverId}
      agentId={target.agentId}
      workspaceId={target.workspaceId}
      composer={SIDE_CHAT_COMPOSER}
      testID="side-chat-panel"
    />
  );
}

export const sideChatPanelRegistration = definePanel("side_chat", {
  component: SideChatPanel,
  useDescriptor: useSideChatDescriptor,
});
