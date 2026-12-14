import { useCallback, useMemo, useState, type ReactElement, type RefObject } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { DaemonRpcError } from "@getpaseo/client";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { PluginAttachmentItem, PluginSerializableIcon } from "@getpaseo/plugin";
import type { PluginAttachmentSourceContribution } from "../types";
import type { PluginComposerPane } from "@getpaseo/plugin/client";
import { searchPluginAttachments } from "@getpaseo/plugin/client/host";
import type { UserComposerAttachment } from "@/attachments/types";
import type { AttachmentMenuItem } from "@/composer/input/input";
import type { ComposerModel, ComposerState } from "@/composer/model";
import { Combobox, ComboboxItem, type ComboboxOption } from "@/components/ui/combobox";
import { StatusBadge } from "@/components/ui/status-badge";
import { useFetchQuery } from "@/data/query";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { toPluginComposer } from "../composer-items/model";
import { ownCopy } from "../freeze";
import { createMenuStateReader } from "./menu-state";
import { PluginIconView } from "../icons";
import { useInstalledPlugins } from "../registry";
import type { InstalledPlugin } from "../types";
import { createPluginResourceAttachment, togglePluginResourceAttachment } from "./model";
import { attachmentOptions, resolveGroupHeaders, statusBadgeVariant } from "./picker-options";
import { attachmentSearchEmptyText, attachmentSourceMenuLabel } from "./presentation";

const SEARCH_STALE_TIME_MS = 30_000;
const SEARCH_MAX_RETRIES = 3;
const EMPTY_ATTACHMENT_ITEMS: PluginAttachmentItem[] = [];
const iconColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function SourceIcon({ icon, color = "" }: { icon: PluginSerializableIcon; color?: string }) {
  return <PluginIconView icon={icon} size={ICON_SIZE.md} color={color} />;
}

const ThemedSourceIcon = withUnistyles(SourceIcon);

function ItemIcon({ icon, color = "" }: { icon: string; color?: string }) {
  return <PluginIconView icon={icon} size={ICON_SIZE.sm} color={color} />;
}

const ThemedItemIcon = withUnistyles(ItemIcon);

interface InstalledAttachmentSource {
  plugin: InstalledPlugin;
  source: PluginAttachmentSourceContribution;
  key: string;
}

interface PluginAttachmentPickerInput {
  serverId: string;
  client: DaemonClient | null;
  connected: boolean;
  attachments: UserComposerAttachment[];
  onChangeAttachments: (attachments: UserComposerAttachment[]) => void;
  anchorRef: RefObject<View | null>;
  /** Where the composer is; sent to sources that ask for it. */
  pane: {
    workspaceId: string | null;
    /** `null` in a pane with no agent yet. */
    agentId: string | null;
    /** The draft tab's id in a pane with no agent yet; `null` otherwise. */
    draftId: string | null;
    /** `null` when the composer has no working directory. */
    cwd: string | null;
  };
  /** The composer's model; `null` until a draft's controls report it. */
  model: ComposerModel | null;
  /**
   * Called with the work a source's `onSelect` started. The composer reports a failure and holds
   * its send until the work is over.
   */
  onPluginAction: (action: Promise<void>) => void;
}

interface PluginAttachmentPickerBinding {
  menuItems: AttachmentMenuItem[];
  picker: ReactElement | null;
}

function installedAttachmentSources(
  plugins: InstalledPlugin[],
  serverId: string,
): InstalledAttachmentSource[] {
  return plugins
    .filter((plugin) => plugin.serverId === serverId)
    .flatMap((plugin) =>
      plugin.attachmentSources.map((source) => ({
        plugin,
        source,
        key: `${plugin.id}/${source.id}`,
      })),
    );
}

/** `onSelect` promises the plugin a pane named by its agent or its draft. */
function namesPane(pane: PluginComposerPane): boolean {
  return pane.agentId !== null || pane.draftId !== null;
}

/**
 * A source that links to the pane needs the composer it will act on, and has nothing to link in
 * the New workspace composer or in a composer that names no pane.
 */
function isSourceAvailable(
  source: PluginAttachmentSourceContribution,
  context: ComposerState["context"] | null,
  pane: PluginComposerPane,
): boolean {
  if (!source.onSelect && !source.menuItem) return true;
  if (!context) return false;
  if (!source.onSelect) return true;
  return context !== "new-workspace" && namesPane(pane);
}

function buildMenuItems(input: {
  sources: InstalledAttachmentSource[];
  model: ComposerModel | null;
  pane: PluginComposerPane;
  t: TFunction;
  onOpen: (key: string) => void;
}): AttachmentMenuItem[] {
  return input.sources.map((entry) => {
    const { key, source, plugin } = entry;
    return {
      id: `plugin:${key}`,
      label: attachmentSourceMenuLabel(input.t, plugin.i18n.resolve(source.title, plugin.locale)),
      icon: <ThemedSourceIcon icon={source.icon} uniProps={iconColorMapping} />,
      onSelect: () => input.onOpen(key),
      // Read only while the menu is open; see createMenuStateReader.
      ...(source.menuItem
        ? {
            liveState: createMenuStateReader({
              plugin,
              source,
              model: input.model,
              pane: input.pane,
            }),
          }
        : {}),
    };
  });
}

function renderLeading(item: PluginAttachmentItem | undefined): ReactElement | null {
  return item?.icon ? <ThemedItemIcon icon={item.icon} uniProps={iconColorMapping} /> : null;
}

function renderTrailing(item: PluginAttachmentItem | undefined): ReactElement | null {
  if (!item?.status) return null;
  return (
    <StatusBadge
      size="xs"
      label={item.status.label}
      variant={statusBadgeVariant(item.status.tone)}
    />
  );
}

/** Links the item through the source's `onSelect`, or toggles it as a tray attachment. False when it could do neither. */
export function selectAttachmentItem(input: {
  entry: InstalledAttachmentSource;
  item: PluginAttachmentItem;
  model: ComposerModel | null;
  pane: PluginComposerPane;
  attachments: UserComposerAttachment[];
  onChangeAttachments: (attachments: UserComposerAttachment[]) => void;
  onPluginAction: (action: Promise<void>) => void;
}): boolean {
  const { plugin, source } = input.entry;
  const { item, model } = input;
  const { onSelect } = source;
  if (onSelect) {
    if (!model || !namesPane(input.pane)) return false;
    const composer = toPluginComposer({ plugin, model, state: model.getState() });
    // An async wrapper turns a synchronous throw into a rejection the composer reports. The item
    // is the search cache's own object, so the plugin gets a copy it may change.
    input.onPluginAction(
      (async () => onSelect({ item: ownCopy(item), composer, pane: input.pane }))(),
    );
    return true;
  }
  const attachment = createPluginResourceAttachment(
    {
      pluginId: plugin.id,
      sourceId: source.id,
      sourceTitle: plugin.i18n.resolve(source.title, plugin.locale),
      sourceIcon: source.icon,
    },
    item,
  );
  input.onChangeAttachments(togglePluginResourceAttachment(input.attachments, attachment));
  return true;
}

function PluginAttachmentOptionRow({
  option,
  item,
  groupLabel,
  active,
  onPress,
}: {
  option: ComboboxOption;
  item: PluginAttachmentItem | undefined;
  groupLabel: string | undefined;
  active: boolean;
  onPress: () => void;
}): ReactElement {
  const leading = renderLeading(item);
  const trailing = renderTrailing(item);
  return (
    <View>
      {groupLabel ? (
        <Text style={styles.groupLabel} numberOfLines={1}>
          {groupLabel}
        </Text>
      ) : null}
      <ComboboxItem
        label={option.label}
        description={option.description}
        active={active}
        onPress={onPress}
        testID={`plugin-attachment-option-${option.id}`}
        leadingSlot={leading}
        trailingSlot={trailing}
      />
    </View>
  );
}

function retryPaneSearch(failureCount: number, error: Error): boolean {
  // A handler's own error is an answer, not a glitch; retrying only delays its message.
  return !(error instanceof DaemonRpcError) && failureCount < SEARCH_MAX_RETRIES;
}

function usePluginAttachmentSearch(args: {
  input: PluginAttachmentPickerInput;
  active: InstalledAttachmentSource | null;
  query: string;
  wantsPaneContext: boolean;
}) {
  const { input, active, query, wantsPaneContext } = args;
  const { workspaceId, agentId, cwd } = input.pane;
  const search = useFetchQuery(
    {
      queryKey: [
        "plugin-attachment-search",
        input.serverId,
        active?.plugin.id ?? "",
        active?.source.id ?? "",
        query,
        // Only a source that reads the pane can answer differently in another one.
        ...(wantsPaneContext ? [workspaceId, agentId, cwd] : []),
      ],
      queryFn: async () => {
        if (!input.client || !active) throw new Error("Plugin host is offline");
        const client = input.client;
        return searchPluginAttachments(
          active.source,
          (method, rpcInput) => client.invokePluginRpc(active.plugin.id, method, rpcInput),
          query,
          { workspaceId, agentId, cwd },
        );
      },
      enabled: input.connected && active !== null,
      dataShape: "list",
      staleTimeMs: SEARCH_STALE_TIME_MS,
      // Sources that predate the pane keep the query client's default retries.
      ...(wantsPaneContext ? { retry: retryPaneSearch } : {}),
    },
    active?.plugin.queryClient,
  );
  const items = search.error
    ? EMPTY_ATTACHMENT_ITEMS
    : (search.data?.items ?? EMPTY_ATTACHMENT_ITEMS);
  return { search, items };
}

export function usePluginAttachmentPicker(
  input: PluginAttachmentPickerInput,
): PluginAttachmentPickerBinding {
  const { t } = useTranslation();
  const plugins = useInstalledPlugins();
  const { model } = input;
  const { workspaceId, agentId, draftId } = input.pane;
  // The identity alone; `cwd` is a search input, not part of which pane this is.
  const pluginPane = useMemo<PluginComposerPane>(
    () => Object.freeze({ workspaceId, agentId, draftId }),
    [workspaceId, agentId, draftId],
  );
  const allSources = useMemo(
    () => installedAttachmentSources(plugins, input.serverId),
    [input.serverId, plugins],
  );
  // The context of a composer never changes, so it is read, not subscribed to: the composer's
  // state changes with every keystroke in the prompt.
  const composerContext = useMemo(() => (model ? model.getState().context : null), [model]);
  const sources = useMemo(
    () => allSources.filter(({ source }) => isSourceAvailable(source, composerContext, pluginPane)),
    [allSources, composerContext, pluginPane],
  );
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const active = sources.find((candidate) => candidate.key === activeKey) ?? null;
  const trimmedQuery = query.trim();
  const wantsPaneContext = active?.source.wantsPaneContext === true;
  const { search, items } = usePluginAttachmentSearch({
    input,
    active,
    query: trimmedQuery,
    wantsPaneContext,
  });
  const options = useMemo(() => attachmentOptions(items), [items]);
  const itemById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const groupHeaders = useMemo(
    () => resolveGroupHeaders({ shownItems: items, wantsPaneContext }),
    [items, wantsPaneContext],
  );
  const close = useCallback(() => {
    setActiveKey(null);
    setQuery("");
  }, []);
  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) close();
    },
    [close],
  );
  const { onChangeAttachments, onPluginAction } = input;
  const handleSelect = useCallback(
    (itemId: string) => {
      const item = itemById.get(itemId);
      if (!active || !item) return;
      const done = selectAttachmentItem({
        entry: active,
        item,
        model,
        pane: pluginPane,
        attachments: input.attachments,
        onChangeAttachments,
        onPluginAction,
      });
      if (done) close();
    },
    [
      active,
      close,
      input.attachments,
      itemById,
      model,
      onChangeAttachments,
      onPluginAction,
      pluginPane,
    ],
  );
  const renderOption = useCallback(
    ({
      option,
      active: isActive,
      onPress,
    }: {
      option: ComboboxOption;
      selected: boolean;
      active: boolean;
      onPress: () => void;
    }) => (
      <PluginAttachmentOptionRow
        key={option.id}
        option={option}
        item={itemById.get(option.id)}
        groupLabel={groupHeaders.get(option.id)}
        active={isActive}
        onPress={onPress}
      />
    ),
    [groupHeaders, itemById],
  );
  const menuItems = useMemo(
    () => buildMenuItems({ sources, model, pane: pluginPane, t, onOpen: setActiveKey }),
    [model, pluginPane, sources, t],
  );
  if (!active) return { menuItems, picker: null };
  return {
    menuItems,
    picker: (
      <Combobox
        options={options}
        value=""
        onSelect={handleSelect}
        renderOption={renderOption}
        searchable
        remoteSearch={wantsPaneContext}
        remoteSearchPending={wantsPaneContext && search.isFetching}
        preserveOptionOrder={wantsPaneContext}
        searchPlaceholder={active.plugin.i18n.resolve(
          active.source.searchPlaceholder,
          active.plugin.locale,
        )}
        title={active.plugin.i18n.resolve(active.source.pickerTitle, active.plugin.locale)}
        open
        onOpenChange={handleOpenChange}
        onSearchQueryChange={setQuery}
        desktopPlacement="top-start"
        anchorRef={input.anchorRef}
        emptyText={attachmentSearchEmptyText(t, search)}
      />
    ),
  };
}

const styles = StyleSheet.create((theme) => ({
  groupLabel: {
    paddingHorizontal: theme.spacing[3],
    paddingTop: theme.spacing[2],
    paddingBottom: theme.spacing[1],
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
  },
}));
