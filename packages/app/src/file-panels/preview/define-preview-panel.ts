// One place that fixes how a preview panel is named, so a viewer is added by calling this helper
// and nothing else drifts. A panel's catalog id is `builtin:<name>`, its presentation title is the
// i18n key `panels.file.filePanels.builtin.<name>`, and its icon is a plugin icon name.
import type { PluginIcon } from "@getpaseo/plugin/client";
import type { FilePanelFileKind } from "../resolve";

export interface PreviewPanelDefinition<Name extends string> {
  readonly name: Name;
  /** Lower-case extensions without the dot. */
  readonly extensions: readonly string[];
  /** Omit it when the daemon reports the format as text or binary depending on its bytes. */
  readonly fileKind?: FilePanelFileKind;
  readonly icon: PluginIcon;
}

export function definePreviewPanel<const Name extends string>(
  definition: PreviewPanelDefinition<Name>,
) {
  const { name, extensions, fileKind, icon } = definition;
  return {
    catalog: {
      id: `builtin:${name}`,
      builtin: true,
      files: { extensions },
      ...(fileKind ? { fileKind } : {}),
    },
    presentation: { title: name, icon },
  } as const;
}
