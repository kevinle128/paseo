import type { ReactElement, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import Maximize2 from "lucide-react-native/icons/maximize-2";
import Minimize2 from "lucide-react-native/icons/minimize-2";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { HeaderToggleButton } from "@/components/headers/header-toggle-button";
import { SidebarMenuToggle } from "@/components/headers/sidebar-menu-toggle";
import {
  iconButtonChromeGlyphSize,
  mutedIconColorMapping,
} from "@/components/ui/icon-button-chrome";
import { useShortcutKeys } from "@/keyboard";
import { useHasOwnedWindowChromeObstruction } from "@/utils/desktop-window";
import type { ShortcutKey } from "@/utils/format-shortcut";
import { useWorkspaceGridCell } from "./grid-cell-context";

const ThemedMaximize = withUnistyles(Maximize2);
const ThemedMinimize = withUnistyles(Minimize2);
const NO_SHORTCUT_KEYS: ShortcutKey[] = [];
const MAXIMIZED_STATE = { expanded: true };
const RESTORED_STATE = { expanded: false };

/**
 * The workspace header's sidebar toggle. A grid cell has no toggle: the sidebar is not the cell's.
 * The cell under the window sidebar button keeps its empty slot so the title starts after it.
 */
export function WorkspaceHeaderSidebarToggle(): ReactElement | null {
  const cell = useWorkspaceGridCell();
  const ownsTopLeftObstruction = useHasOwnedWindowChromeObstruction("top-left");
  return cell && !ownsTopLeftObstruction ? null : <SidebarMenuToggle />;
}

/** Maximize or restore button for the cell header. Renders nothing in Normal mode. */
export function GridCellMaximizeButton({
  alignToEdge = false,
}: {
  /** Set when no control follows the button: pulls it into the header's trailing padding. */
  alignToEdge?: boolean;
} = {}): ReactElement | null {
  const { t } = useTranslation();
  const cell = useWorkspaceGridCell();
  const shortcutKeys =
    useShortcutKeys("paseo/workspace.cell.maximize.toggle")?.[0] ?? NO_SHORTCUT_KEYS;
  if (!cell) {
    return null;
  }
  const label = cell.isMaximized
    ? t("workspace.gridCell.restore")
    : t("workspace.gridCell.maximize");
  const Icon = cell.isMaximized ? ThemedMinimize : ThemedMaximize;
  return (
    <HeaderToggleButton
      onPress={cell.toggleMaximize}
      tooltipLabel={label}
      tooltipKeys={shortcutKeys}
      tooltipSide="bottom"
      testID="workspace-grid-cell-maximize"
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={cell.isMaximized ? MAXIMIZED_STATE : RESTORED_STATE}
      style={alignToEdge ? styles.edge : undefined}
    >
      <Icon
        size={iconButtonChromeGlyphSize("large")}
        strokeWidth={1.5}
        uniProps={mutedIconColorMapping}
      />
    </HeaderToggleButton>
  );
}

/**
 * The cell header's trailing controls: the maximize button, then the Explorer toggle, which keeps
 * the trailing edge. Without an Explorer control the maximize button takes the edge itself.
 */
export function GridCellTrailingActions({
  explorerAction,
}: {
  explorerAction: ReactNode;
}): ReactElement {
  return (
    <>
      <GridCellMaximizeButton alignToEdge={explorerAction == null} />
      {explorerAction}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  edge: {
    marginRight: { xs: 0, md: -theme.spacing[2] },
  },
}));
