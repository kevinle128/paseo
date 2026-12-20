import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type ComponentType,
  type ReactElement,
  type RefObject,
} from "react";
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type NativeSyntheticEvent,
  type PressableStateCallbackType,
  type TextInputKeyPressEventData,
} from "react-native";
import { useTranslation } from "react-i18next";
import Plus from "lucide-react-native/icons/plus";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { FormTextInput } from "@/components/ui/form-field";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { isWeb } from "@/constants/platform";
import { Shortcut } from "@/components/ui/shortcut";
import { useShortcutKeys } from "@/keyboard";
import { useToast } from "@/contexts/toast-context";
import { useActionHandler, useActionScope } from "@/actions";
import { usePaneContext, usePaneFocus } from "@/panels/pane-context";
import { definePanel, type PanelIconProps } from "@/panels/panel-registry";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { isImeComposingKeyboardEvent } from "@/utils/keyboard-ime";
import { createWorkspaceFileTabTarget } from "@/workspace/file-open";
import {
  useNewTabLauncher,
  useWorkspaceTabLaunchCatalog,
  type WorkspaceTabLaunchItem,
} from "@/workspace-tabs/launcher";
import { findWorkspaceFileByName } from "@/workspace-tabs/launcher/internal/find-file";
import { classifyLauncherSearch } from "@/workspace-tabs/launcher/internal/search-intent";

const ThemedPlus = withUnistyles(Plus);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
/** Every launcher card leads with the same glyph box so labels share one rail. */
const LAUNCHER_ICON_SIZE = ICON_SIZE.md;
const LAUNCHER_MAX_WIDTH = 470;
const CARD_WIDTH = 104;
const ROW_DATA_SET = { newTabLauncherRow: "true" };
const ROW_SELECTOR = '[data-new-tab-launcher-row="true"]';
function LauncherIcon({
  Icon,
  color = "",
}: {
  Icon: ComponentType<PanelIconProps>;
  color?: string;
}) {
  return <Icon size={LAUNCHER_ICON_SIZE} color={color} />;
}

const ThemedLauncherIcon = withUnistyles(LauncherIcon);

const NEW_TAB_PANEL_ACTIONS = [
  "paseo/workspace.tab.target.agent",
  "paseo/workspace.terminal.new",
  "paseo/workspace.tab.target.browser",
  "paseo/workspace.tab.target.changes",
  "paseo/workspace.tab.target.files",
] as const;

function launcherForAction(
  actionId: string,
  itemsById: ReadonlyMap<string, WorkspaceTabLaunchItem>,
): WorkspaceTabLaunchItem | undefined {
  switch (actionId) {
    case "paseo/workspace.tab.target.agent":
      return itemsById.get("agent");
    case "paseo/workspace.terminal.new":
      return itemsById.get("terminal");
    case "paseo/workspace.tab.target.browser":
      return itemsById.get("browser");
    case "paseo/workspace.tab.target.changes":
      return itemsById.get("changes");
    case "paseo/workspace.tab.target.files":
      return itemsById.get("files");
    default:
      return undefined;
  }
}

function cardStyle({
  pressed,
  hovered = false,
  focused = false,
}: PressableStateCallbackType & { hovered?: boolean; focused?: boolean }) {
  return [
    styles.card,
    (hovered || focused) && styles.cardHovered,
    focused && styles.cardFocused,
    pressed && styles.cardPressed,
  ];
}

function LauncherShortcut({ actionId }: { actionId: string }): ReactElement | null {
  const keys = useShortcutKeys(actionId);
  return keys ? <Shortcut chord={keys} /> : null;
}

function LauncherCard({ item }: { item: WorkspaceTabLaunchItem }) {
  const { tabId } = usePaneContext();
  const handlePress = useCallback(() => {
    item.launch({ kind: "replace", tabId });
  }, [item, tabId]);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={item.label}
      dataSet={ROW_DATA_SET}
      disabled={item.disabled}
      onPress={handlePress}
      style={cardStyle}
      tabIndex={-1}
      testID={`workspace-new-tab-${item.id}`}
    >
      {item.Icon ? <ThemedLauncherIcon Icon={item.Icon} uniProps={mutedColorMapping} /> : null}
      <View>
        <Text numberOfLines={1} style={styles.cardLabel}>
          {item.label}
        </Text>
        {item.caption ? (
          <Text numberOfLines={1} style={styles.cardCaption}>
            {item.caption}
          </Text>
        ) : null}
        {item.shortcutActionId ? <LauncherShortcut actionId={item.shortcutActionId} /> : null}
      </View>
    </Pressable>
  );
}

/** A web address opens a browser tab; any other text is a file name to open from the workspace. */
function LauncherSearch({
  inputRef,
  onArrowDown,
}: {
  inputRef: RefObject<EditingTextInputHandle | null>;
  onArrowDown: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const launcher = useNewTabLauncher();
  const { serverId, workspaceId, tabId, retargetCurrentTab } = usePaneContext();
  const client = useSessionStore((state) => state.sessions[serverId]?.client ?? null);
  const cwd = useWorkspaceDirectory(serverId, workspaceId);
  const queryRef = useRef("");
  // Each search, each edit of the query, and unmounting the launcher supersede any lookup
  // still in flight.
  const searchGenerationRef = useRef(0);
  useEffect(() => {
    const generation = searchGenerationRef;
    return () => {
      generation.current += 1;
    };
  }, []);
  const handleChangeText = useCallback((text: string) => {
    if (text !== queryRef.current) searchGenerationRef.current += 1;
    queryRef.current = text;
  }, []);

  const submit = useCallback(async () => {
    const generation = ++searchGenerationRef.current;
    const intent = classifyLauncherSearch(queryRef.current, {
      browserAvailable: launcher.showBrowser,
    });
    if (!intent) return;
    if (intent.kind === "url") {
      launcher.launch({ kind: "browser", url: intent.url }, { kind: "replace", tabId });
      return;
    }
    const path =
      client && cwd
        ? await findWorkspaceFileByName({
            getDirectorySuggestions: (input) => client.getDirectorySuggestions(input),
            cwd,
            query: intent.query,
          })
        : null;
    if (generation !== searchGenerationRef.current) return;
    if (path) {
      retargetCurrentTab(createWorkspaceFileTabTarget({ path }));
      return;
    }
    toast.error(t("common.errors.noFileFound", { token: intent.query }));
  }, [client, cwd, launcher, retargetCurrentTab, t, tabId, toast]);

  const handleKeyPress = useCallback(
    (event: NativeSyntheticEvent<TextInputKeyPressEventData>) => {
      const key = event.nativeEvent as TextInputKeyPressEventData & {
        isComposing?: boolean;
        keyCode?: number;
      };
      if (isImeComposingKeyboardEvent(key)) return;
      if (key.key === "Enter") {
        event.preventDefault();
        void submit();
      } else if (key.key === "ArrowDown") {
        // RN Web inputs stop keydown before the panel's own listener, so the arrow is handled here.
        event.preventDefault();
        onArrowDown();
      }
    },
    [onArrowDown, submit],
  );

  const placeholder = launcher.showBrowser
    ? t("workspace.tabs.launcher.searchPlaceholder")
    : t("workspace.tabs.launcher.searchFilesPlaceholder");

  return (
    <FormTextInput
      ref={inputRef}
      accessibilityLabel={placeholder}
      placeholder={placeholder}
      autoCapitalize="none"
      autoCorrect={false}
      blurOnSubmit={false}
      returnKeyType="go"
      onChangeText={handleChangeText}
      onKeyPress={handleKeyPress}
      frameStyle={styles.search}
      testID="workspace-new-tab-search"
    />
  );
}

function useNewTabDescriptor() {
  const { t } = useTranslation();
  const label = t("workspace.tabs.actions.newTab");
  return {
    label,
    subtitle: label,
    tooltip: label,
    titleState: "ready" as const,
    icon: ThemedPlus,
    statusBucket: null,
  };
}

const NewTabPanel = memo(function NewTabPanel(): ReactElement {
  const { host, serverId, tabId } = usePaneContext();
  const { isInteractive, focusPane } = usePaneFocus();
  const containerRef = useRef<View | null>(null);
  const searchRef = useRef<EditingTextInputHandle | null>(null);
  const items = useWorkspaceTabLaunchCatalog({
    serverId,
    purpose: host === "explorer" ? "supporting" : "primary",
    host,
  });
  const itemsById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const hasSearch = host === "explorer";
  const handlesWorkspaceShortcuts = isInteractive && host === "main";

  const focusFirstCard = useCallback(() => {
    const container: unknown = containerRef.current;
    if (!isWeb || !(container instanceof HTMLElement)) return;
    container.querySelector<HTMLElement>(ROW_SELECTOR)?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!isWeb || !isInteractive) return;
    const container: unknown = containerRef.current;
    if (!(container instanceof HTMLElement)) return;
    const webContainer = container as HTMLElement;

    function cards() {
      return Array.from(webContainer.querySelectorAll(ROW_SELECTOR)) as HTMLElement[];
    }
    // The search box, when there is one, is where typing starts; the first card is the fallback.
    function focusDefault() {
      if (searchRef.current) searchRef.current.focus();
      else focusFirstCard();
    }
    function handlePointerDown(event: PointerEvent) {
      focusPane();
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest(`${ROW_SELECTOR}, input, textarea`)) {
        requestAnimationFrame(focusDefault);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      // The search box owns its own keys: arrows move the caret, and its ArrowDown handler
      // moves to the cards.
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest("input, textarea, [contenteditable='true']")) return;
      const availableCards = cards();
      const currentIndex = availableCards.findIndex((card) => card === document.activeElement);
      let direction = 0;
      if (event.key === "ArrowDown" || event.key === "ArrowRight") {
        direction = 1;
      } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
        direction = -1;
      }
      if (direction !== 0 && availableCards.length > 0) {
        event.preventDefault();
        if (direction < 0 && currentIndex === 0 && searchRef.current) {
          searchRef.current.focus();
          return;
        }
        let start = currentIndex;
        if (currentIndex < 0) {
          start = direction > 0 ? -1 : 0;
        }
        const nextIndex = (start + direction + availableCards.length) % availableCards.length;
        availableCards[nextIndex]?.focus();
      }
      if (event.key === "Enter" && currentIndex >= 0) {
        event.preventDefault();
        availableCards[currentIndex]?.click();
      }
    }

    webContainer.addEventListener("pointerdown", handlePointerDown, true);
    webContainer.addEventListener("keydown", handleKeyDown);
    focusDefault();
    return () => {
      webContainer.removeEventListener("pointerdown", handlePointerDown, true);
      webContainer.removeEventListener("keydown", handleKeyDown);
    };
  }, [focusFirstCard, focusPane, isInteractive]);

  // The panel stands in for the tab it will replace, so its launchers take the
  // new-tab keys ahead of the workspace while it holds the pane's focus.
  const actionScope = useActionScope("paseo/new-tab", { active: handlesWorkspaceShortcuts });
  useActionHandler(
    NEW_TAB_PANEL_ACTIONS,
    ({ actionId }) => {
      const item = launcherForAction(actionId, itemsById);
      if (!item) return { handled: false };
      item.launch({ kind: "replace", tabId });
    },
    { scope: actionScope },
  );

  return (
    <View ref={containerRef} style={styles.container} testID="workspace-new-tab-panel">
      <ScrollView contentContainerStyle={styles.scrollContent}>
        <View style={styles.rail}>
          {hasSearch ? <LauncherSearch inputRef={searchRef} onArrowDown={focusFirstCard} /> : null}
          <View style={styles.cards}>
            {items.map((item) => (
              <LauncherCard key={item.id} item={item} />
            ))}
          </View>
        </View>
      </ScrollView>
    </View>
  );
});

export const newTabPanelRegistration = definePanel("new_tab", {
  component: NewTabPanel,
  useDescriptor: useNewTabDescriptor,
});

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[6],
  },
  rail: {
    width: "100%",
    maxWidth: LAUNCHER_MAX_WIDTH,
    gap: theme.spacing[4],
  },
  search: { width: "100%" },
  cards: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  card: {
    width: CARD_WIDTH,
    height: 70,
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: "transparent",
    outlineWidth: 0,
    outlineColor: "transparent",
    backgroundColor: theme.colors.surface1,
  },
  cardHovered: { backgroundColor: theme.colors.surface2 },
  cardFocused: { borderColor: theme.colors.borderAccent },
  cardPressed: { opacity: 0.85 },
  cardLabel: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  cardCaption: { color: theme.colors.foregroundExtraMuted, fontSize: theme.fontSize.sm },
}));
