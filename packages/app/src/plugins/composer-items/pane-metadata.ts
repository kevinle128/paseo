import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { PluginComposerPane } from "@getpaseo/plugin/client";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { cloneAndFreeze } from "../freeze";
import type { InstalledPlugin } from "../types";
import { pluginComposersSource } from "./source";

const NO_METADATA: Readonly<Record<string, JsonValue>> = Object.freeze({});

/**
 * The live metadata of the one pane `pane` names. A running agent's comes from its composer; a
 * draft's is what its agent will be created with, so it is the same value the agent gets on the
 * first message.
 */
export function readPaneMetadata(
  plugin: InstalledPlugin,
  pane: Pick<PluginComposerPane, "agentId" | "draftId">,
): Readonly<Record<string, JsonValue>> | null {
  const { agentId, draftId } = pane;
  if ((agentId === null) === (draftId === null)) {
    throw new Error("A pane names exactly one of agentId and draftId");
  }
  if (agentId !== null) {
    return pluginComposersSource(plugin).resolve({ agentId })[0]?.agent.metadata ?? null;
  }
  const draftKey = buildDraftStoreKey({ serverId: plugin.serverId, agentId: "", draftId });
  const metadata = useDraftStore.getState().metadataByDraftKey[draftKey];
  return metadata ? cloneAndFreeze(metadata) : NO_METADATA;
}

/**
 * The pane a composer sits in. A draft pane has no agent, so it is named by its tab's draft id;
 * a pane with an agent is named by the agent. The New workspace composer has no draft id and
 * so names neither.
 */
export function resolveComposerPane(input: {
  workspaceId: string | null;
  agentId: string;
  draftId: string | null;
  isDraftComposer: boolean;
}): PluginComposerPane {
  const { workspaceId, agentId, draftId, isDraftComposer } = input;
  return isDraftComposer
    ? { workspaceId, agentId: null, draftId }
    : { workspaceId, agentId, draftId: null };
}
