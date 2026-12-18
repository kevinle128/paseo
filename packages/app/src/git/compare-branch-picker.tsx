import { useCallback, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import ArrowRight from "lucide-react-native/icons/arrow-right";
import GitBranch from "lucide-react-native/icons/git-branch";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { Theme } from "@/styles/theme";
import { Combobox, ComboboxItem, type ComboboxProps } from "@/components/ui/combobox";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ToolbarLabelSelectTrigger } from "@/components/ui/toolbar-label-trigger";
import { Button } from "@/components/ui/button";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import {
  refLabel,
  useBaseBranchRefs,
  useWorkspaceBaseBranchSupported,
} from "./workspace-base-branch-picker";
import { workspaceBaseBranchLabel } from "./workspace-base-branch-label";

interface CompareBranchPickerProps {
  serverId: string;
  cwd: string;
  /** The ref the Branch scope compares against right now, or null when the checkout has none. */
  baseRef: string | null;
  /** The repository's default branch, tagged "default" in the list. */
  defaultBaseRef?: string;
  /** The checkout has origin, so a local branch needs telling apart from origin's. */
  hasRemote: boolean;
  /** The Branch scope is selected. Elsewhere the picker is dimmed, and a pick switches to Branch. */
  branchScopeActive: boolean;
  onSelect: (baseRef: string) => void;
}

const ThemedArrowRight = withUnistyles(ArrowRight);
const ThemedGitBranch = withUnistyles(GitBranch);
const mutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

export function CompareBranchPicker({
  serverId,
  cwd,
  baseRef,
  defaultBaseRef,
  hasRemote,
  branchScopeActive,
  onSelect,
}: CompareBranchPickerProps) {
  const { t } = useTranslation();
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useWorkspaceBaseBranchSupported(serverId);
  const anchorRef = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const query = useDebouncedValue(search, 200);
  const branches = useBaseBranchRefs({ serverId, cwd, query, enabled: open });
  const options = useMemo(
    () => (branches.data ?? []).map((ref) => ({ id: ref, label: refLabel(ref) })),
    [branches.data],
  );
  const title = t("workspace.git.diff.compareBranch.title");
  const label = baseRef
    ? workspaceBaseBranchLabel(baseRef, { hasRemote })
    : t("workspace.git.diff.compareBranch.choose");

  const { refetch, isError, error } = branches;
  const handleOpen = useCallback(() => {
    setSearch("");
    setOpen(true);
  }, []);
  const handleSelect = useCallback(
    (ref: string) => {
      setOpen(false);
      onSelect(ref);
    },
    [onSelect],
  );
  const handleRetry = useCallback(() => {
    void refetch();
  }, [refetch]);
  const branchIcon = useMemo(() => <ThemedGitBranch size={14} uniProps={mutedColor} />, []);
  const defaultTag = useMemo(
    () => <Text style={styles.defaultTag}>{t("workspace.git.diff.compareBranch.default")}</Text>,
    [t],
  );
  const renderOption = useCallback<NonNullable<ComboboxProps["renderOption"]>>(
    ({ option, selected, active, onPress }) => (
      <ComboboxItem
        label={option.label}
        leadingSlot={branchIcon}
        trailingSlot={option.id === defaultBaseRef ? defaultTag : undefined}
        selected={selected}
        active={active}
        onPress={onPress}
      />
    ),
    [branchIcon, defaultBaseRef, defaultTag],
  );
  const footer = useMemo(
    () =>
      isError ? (
        <View style={styles.footer}>
          <Text accessibilityRole="alert" testID="compare-branch-error" style={styles.error}>
            {error.message}
          </Text>
          <Button variant="outline" onPress={handleRetry}>
            {t("common.actions.retry")}
          </Button>
        </View>
      ) : undefined,
    [error, handleRetry, isError, t],
  );

  const anchorStyle = useMemo(
    () => [styles.anchor, branchScopeActive ? null : styles.dimmed],
    [branchScopeActive],
  );

  if (!supported) {
    return (
      <View style={anchorStyle} testID="compare-branch-picker">
        <ThemedArrowRight size={14} uniProps={mutedColor} />
        <Text style={styles.text} numberOfLines={1}>
          {label}
        </Text>
      </View>
    );
  }

  return (
    <View ref={anchorRef} collapsable={false} style={anchorStyle} testID="compare-branch-picker">
      <ThemedArrowRight size={14} uniProps={mutedColor} />
      <Tooltip delayDuration={300} enabledOnDesktop={!branchScopeActive}>
        <TooltipTrigger asChild>
          <ToolbarLabelSelectTrigger
            testID="compare-branch-trigger"
            label={label}
            open={open}
            disabled={!connected}
            accessibilityRole="button"
            accessibilityLabel={title}
            onPress={handleOpen}
          />
        </TooltipTrigger>
        <TooltipContent side="bottom">
          <Text style={styles.tooltipText}>{t("workspace.git.diff.compareBranch.onlyBranch")}</Text>
        </TooltipContent>
      </Tooltip>
      <Combobox
        options={options}
        value={baseRef ?? ""}
        onSelect={handleSelect}
        searchable
        onSearchQueryChange={setSearch}
        searchPlaceholder={t("branchSwitcher.searchPlaceholder")}
        emptyText={branches.isFetching ? t("common.states.loading") : t("branchSwitcher.empty")}
        title={title}
        open={open}
        onOpenChange={setOpen}
        anchorRef={anchorRef}
        desktopPlacement="bottom-start"
        desktopPreventInitialFlash
        desktopMinWidth={300}
        renderOption={renderOption}
        footer={footer}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The branch name truncates first so a short base like "main" stays readable.
  anchor: {
    flexShrink: 1,
    minWidth: 0,
    maxWidth: "50%",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  dimmed: { opacity: 0.5 },
  footer: { padding: theme.spacing[3], gap: theme.spacing[2] },
  text: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.sm },
  defaultTag: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  tooltipText: { color: theme.colors.popoverForeground, fontSize: theme.fontSize.sm },
}));
