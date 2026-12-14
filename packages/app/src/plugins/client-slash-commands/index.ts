import { useMemo } from "react";
import type { ComposerModel } from "@/composer/model";
import { createPluginAgentActionContext, createPluginWorkspaceActionContext } from "../actions";
import { createPluginClientStateSource } from "../client-state/source";
import { toPluginComposer } from "../composer-items/model";
import { createPluginNavigation } from "../navigation";
import { useInstalledPlugins } from "../registry";
import {
  parseDraftSlashCommandResult,
  selectPluginSlashCommands,
  type PluginDraftSlashCommandOutput,
} from "./model";

export interface PluginClientSlashCommand {
  pluginId: string;
  name: string;
  description: string;
  argumentHint: string;
  /** True when the command runs in a pane with no agent, where its result is the first message. */
  runsInDraft: boolean;
  run(args: string): Promise<PluginDraftSlashCommandOutput | null>;
}

export function usePluginClientSlashCommands(input: {
  serverId: string;
  workspaceId: string | null | undefined;
  agentId: string;
  /** `"draft"` is a pane with no agent yet. */
  composerContext: "agent" | "draft";
  /** The composer's model; a draft pane has none until its controls report it. */
  model: ComposerModel | null;
}): PluginClientSlashCommand[] {
  const installed = useInstalledPlugins();
  return useMemo(() => {
    if (!input.workspaceId) return [];
    const workspaceId = input.workspaceId;
    const model = input.model;
    const state = createPluginClientStateSource(input.serverId);
    const navigation = createPluginNavigation({
      serverId: input.serverId,
      workspaceId,
    });
    return installed
      .filter((plugin) => plugin.serverId === input.serverId)
      .flatMap((plugin) =>
        selectPluginSlashCommands({
          commands: plugin.clientSlashCommands,
          context: input.composerContext,
          agentExists: input.composerContext === "agent" && Boolean(state.getAgent(input.agentId)),
          workspaceExists: Boolean(state.getWorkspace(workspaceId)),
        }).flatMap((contribution) => {
          const runsInDraft = input.composerContext === "draft" && contribution.context === "agent";
          // A draft command needs the composer it will act on.
          if (runsInDraft && !model) return [];
          return [
            {
              pluginId: plugin.id,
              name: contribution.name,
              description: plugin.i18n.resolve(contribution.description, plugin.locale),
              argumentHint: plugin.i18n.resolve(contribution.argumentHint, plugin.locale),
              runsInDraft,
              async run(args: string) {
                if (
                  contribution.context === "agent" &&
                  contribution.draft &&
                  runsInDraft &&
                  model
                ) {
                  const composer = toPluginComposer({ plugin, model, state: model.getState() });
                  const result = await contribution.draft.onSubmit({ workspaceId, args, composer });
                  return parseDraftSlashCommandResult(contribution.name, result);
                }
                const context =
                  contribution.context === "agent"
                    ? createPluginAgentActionContext({
                        plugin,
                        navigation,
                        state,
                        workspaceId,
                        agentId: input.agentId,
                      })
                    : createPluginWorkspaceActionContext({
                        plugin,
                        navigation,
                        state,
                        workspaceId,
                      });
                if (contribution.context === "agent" && context?.context === "agent")
                  await contribution.onSubmit({ ...context, args });
                else if (contribution.context === "workspace" && context?.context === "workspace")
                  await contribution.onSubmit({ ...context, args });
                return null;
              },
            },
          ];
        }),
      );
  }, [
    input.agentId,
    input.composerContext,
    input.model,
    input.serverId,
    input.workspaceId,
    installed,
  ]);
}
