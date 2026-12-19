import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import PanelRight from "lucide-react-native/icons/panel-right";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { WINDOW_NO_DRAG_DATASET } from "@/components/desktop/titlebar-drag-region";
import { HeaderToggleButton, headerIconSlotStyle } from "@/components/headers/header-toggle-button";
import { SidebarCloseButton } from "@/components/headers/sidebar-close-button";
import {
  extraMutedIconColorMapping,
  iconButtonChromeGlyphSize,
  mutedIconColorMapping,
} from "@/components/ui/icon-button-chrome";
import { WORKSPACE_SECONDARY_HEADER_HEIGHT } from "@/constants/layout";
import { useShortcutKeys } from "@/keyboard";
import { useHasWindowChromeObstruction } from "@/utils/desktop-window";

const ThemedPanelRight = withUnistyles(PanelRight);

export interface WorkspaceExplorerToggleMenu {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  content: ReactNode;
}

interface WorkspaceExplorerToggleProps {
  onPress: () => void;
  label: string;
  tooltipLabel: string;
  menu: WorkspaceExplorerToggleMenu | null;
  accessibilityState: { expanded: boolean };
  mobile: boolean;
  style?: StyleProp<ViewStyle>;
}

function WorkspaceExplorerToggle({
  onPress,
  label,
  tooltipLabel,
  menu,
  accessibilityState,
  mobile,
  style,
}: WorkspaceExplorerToggleProps) {
  const tooltipChord = useShortcutKeys("paseo/sidebar.toggle.right");
  return (
    <HeaderToggleButton
      testID="workspace-explorer-toggle"
      onPress={onPress}
      tooltipLabel={tooltipLabel}
      tooltipChord={tooltipChord}
      menu={menu ?? undefined}
      tooltipSide="left"
      style={style}
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={accessibilityState}
    >
      <ThemedPanelRight
        size={iconButtonChromeGlyphSize("large")}
        strokeWidth={1.5}
        uniProps={mobile ? mutedIconColorMapping : extraMutedIconColorMapping}
      />
    </HeaderToggleButton>
  );
}

export function useWorkspaceExplorerControls({
  hasWorkspace,
  compact,
  focusMode,
  expanded,
  onToggle,
  menu,
}: {
  hasWorkspace: boolean;
  compact: boolean;
  focusMode: boolean;
  expanded: boolean;
  onToggle: () => void;
  /** The Open tabs menu the toggle shows while the Side panel is closed and has tabs. */
  menu: WorkspaceExplorerToggleMenu | null;
}) {
  const { t } = useTranslation();
  const hasLeadingWindowControls = useHasWindowChromeObstruction("top-left");
  const inDesktopTitlebar = hasLeadingWindowControls && hasWorkspace && !compact && !focusMode;

  return useMemo(() => {
    const props = {
      label: expanded
        ? t("workspace.tabs.explorerSidebar.close")
        : t("workspace.tabs.explorerSidebar.open"),
      tooltipLabel: expanded
        ? t("workspace.tabs.explorerSidebar.hideTabs")
        : t("workspace.tabs.explorerSidebar.showTabs"),
      onPress: onToggle,
      menu,
      accessibilityState: { expanded },
    };

    if (inDesktopTitlebar) {
      // Keep the button in the header Tab order. The active rail carves its slot out of the drag region.
      const headerSlot = expanded ? null : (
        <View
          pointerEvents="none"
          style={[headerIconSlotStyle.slot, styles.headerAction]}
          dataSet={WINDOW_NO_DRAG_DATASET}
        />
      );
      return {
        inDesktopTitlebar,
        headerAction: headerSlot,
        compactAction: headerSlot,
        dockAction: (
          <View
            pointerEvents="none"
            style={[headerIconSlotStyle.slot, styles.dockAction]}
            dataSet={WINDOW_NO_DRAG_DATASET}
          />
        ),
        titlebarAction: (
          <View
            pointerEvents="box-none"
            style={styles.titlebarSlot}
            dataSet={WINDOW_NO_DRAG_DATASET}
          >
            <WorkspaceExplorerToggle {...props} mobile={false} />
          </View>
        ),
      };
    }

    return {
      inDesktopTitlebar,
      headerAction: compact ? null : (
        <WorkspaceExplorerToggle {...props} mobile={false} style={styles.headerAction} />
      ),
      compactAction: <WorkspaceExplorerToggle {...props} mobile />,
      dockAction: compact ? (
        <SidebarCloseButton
          label={props.label}
          onPress={onToggle}
          testID="workspace-explorer-toggle"
          accessibilityState={props.accessibilityState}
        />
      ) : null,
      titlebarAction: null,
    };
  }, [compact, expanded, inDesktopTitlebar, menu, onToggle, t]);
}

const styles = StyleSheet.create((theme) => ({
  headerAction: {
    marginRight: { xs: 0, md: -theme.spacing[2] },
  },
  dockAction: {
    // The dock divider is absolutely positioned. Match the other headers' content center.
    marginBottom: theme.borderWidth[1],
  },
  titlebarSlot: {
    position: "absolute",
    top: 0,
    right: theme.spacing[1],
    height: WORKSPACE_SECONDARY_HEADER_HEIGHT,
    // Center with the bordered workspace header and Explorer tabs row.
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: "transparent",
    justifyContent: "center",
    // Above the Side panel that covers a narrow row, so the toggle still closes it.
    zIndex: 11,
  },
}));
