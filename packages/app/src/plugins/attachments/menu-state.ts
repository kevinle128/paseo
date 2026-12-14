import type { PluginComposerPane } from "@getpaseo/plugin/client";
import type { ComposerModel, ComposerState } from "@/composer/model";
import { toPluginComposer } from "../composer-items/model";
import type { InstalledPlugin, PluginAttachmentSourceContribution } from "../types";

export interface AttachmentMenuRowState {
  disabled: boolean;
  tooltip: string | undefined;
}

const DEFAULT_ROW_STATE: AttachmentMenuRowState = { disabled: false, tooltip: undefined };

function evaluate(
  plugin: InstalledPlugin,
  source: PluginAttachmentSourceContribution,
  model: ComposerModel,
  state: ComposerState,
  pane: PluginComposerPane,
): AttachmentMenuRowState {
  try {
    const menu = source.menuItem?.(toPluginComposer({ plugin, model, state }), { pane });
    if (!menu) return DEFAULT_ROW_STATE;
    return {
      disabled: menu.disabled === true,
      tooltip: menu.hint === undefined ? undefined : plugin.i18n.resolve(menu.hint, plugin.locale),
    };
  } catch (error) {
    console.warn(`[plugins] ${plugin.id}/${source.id} menuItem failed`, error);
    return DEFAULT_ROW_STATE;
  }
}

/**
 * Reads a source's `menuItem` for the open attachment menu. Nothing runs until a row reads it, so
 * a closed menu costs the composer nothing while the user types; a row subscribes to the model
 * only while it is on screen. The result is the same object until the model's state changes.
 */
export function createMenuStateReader(input: {
  plugin: InstalledPlugin;
  source: PluginAttachmentSourceContribution;
  model: ComposerModel | null;
  pane: PluginComposerPane;
}): { subscribe(listener: () => void): () => void; read(): AttachmentMenuRowState } {
  const { plugin, source, model, pane } = input;
  let lastState: ComposerState | null = null;
  let lastResult = DEFAULT_ROW_STATE;
  return {
    subscribe: (listener) => (model ? model.subscribe(listener) : () => undefined),
    read() {
      if (!model || !source.menuItem) return DEFAULT_ROW_STATE;
      const state = model.getState();
      if (state !== lastState) {
        lastState = state;
        lastResult = evaluate(plugin, source, model, state, pane);
      }
      return lastResult;
    },
  };
}
