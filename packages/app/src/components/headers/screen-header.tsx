import { ComposerDockBackground } from "@/composer/dock";
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import type { LayoutChangeEvent } from "react-native";
import { View, type StyleProp, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import {
  HEADER_INNER_HEIGHT,
  HEADER_INNER_HEIGHT_MOBILE,
  HEADER_TOP_PADDING_MOBILE,
  useIsCompactFormFactor,
} from "@/constants/layout";
import { WindowChromeSafeArea } from "@/utils/desktop-window";
import { TitlebarDragSurface } from "@/components/desktop/titlebar-drag-surface";
import { isWeb } from "@/constants/platform";
import { useWorkspaceGridCell } from "@/pinned-grid/grid-cell-context";
import {
  HEADER_INTERACTIVE_SELECTOR,
  useHeaderMaximizeDoubleClick,
} from "@/pinned-grid/use-header-maximize-double-click";

interface ScreenHeaderProps {
  left?: ReactNode;
  right?: ReactNode;
  leftStyle?: StyleProp<ViewStyle>;
  rightStyle?: StyleProp<ViewStyle>;
  borderless?: boolean;
  onRowLayout?: (event: LayoutChangeEvent) => void;
}

/**
 * Shared frame for the home/back headers so we only maintain padding, border,
 * and safe-area logic in one place.
 */
export function ScreenHeader({
  left,
  right,
  leftStyle,
  rightStyle,
  borderless,
  onRowLayout,
}: ScreenHeaderProps) {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  const isMobile = useIsCompactFormFactor();
  const gridCell = useWorkspaceGridCell();
  const innerRef = useRef<View | null>(null);
  useHeaderMaximizeDoubleClick(innerRef);
  const beginHeaderDrag = gridCell?.beginHeaderDrag ?? null;

  // The press is observed, never prevented, so the header keeps its native double-click.
  useEffect(() => {
    const node: unknown = innerRef.current;
    if (!isWeb || !beginHeaderDrag || !(node instanceof HTMLElement)) {
      return undefined;
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest(HEADER_INTERACTIVE_SELECTOR)) {
        return;
      }
      beginHeaderDrag(event);
    };
    node.addEventListener("pointerdown", handlePointerDown);
    return () => node.removeEventListener("pointerdown", handlePointerDown);
  }, [beginHeaderDrag]);

  // Only add extra padding on mobile for better touch targets; on desktop, only use safe area insets
  const topPadding = isMobile ? HEADER_TOP_PADDING_MOBILE : 0;
  const baseHorizontalPadding = isMobile ? theme.spacing[2] : theme.spacing[3];

  const innerStyle = useMemo(
    () => [styles.inner, { paddingTop: insets.top + topPadding }],
    [insets.top, topPadding],
  );
  const rowStyle = useMemo(() => [styles.row, borderless && styles.borderless], [borderless]);
  const headerStyle = useMemo(
    () => [styles.header, gridCell?.isFocused && styles.headerFocusedCell],
    [gridCell?.isFocused],
  );
  const leftCombinedStyle = useMemo(() => [styles.left, leftStyle], [leftStyle]);
  const rightCombinedStyle = useMemo(() => [styles.right, rightStyle], [rightStyle]);

  return (
    <ComposerDockBackground style={headerStyle} testID="composer-dock-header">
      <View ref={innerRef} style={innerStyle}>
        {/* A grid cell header is not a window drag area: its drag reorders the grid. */}
        <TitlebarDragSurface style={styles.dragSurface} draggable={gridCell === null}>
          <WindowChromeSafeArea
            placement="inline"
            horizontalPadding={baseHorizontalPadding}
            onLayout={onRowLayout}
            style={rowStyle}
          >
            <View style={leftCombinedStyle}>{left}</View>
            <View style={rightCombinedStyle}>{right}</View>
          </WindowChromeSafeArea>
        </TitlebarDragSurface>
      </View>
    </ComposerDockBackground>
  );
}

const styles = StyleSheet.create((theme) => ({
  header: {
    backgroundColor: theme.colors.surface0,
  },
  headerFocusedCell: {
    backgroundColor: `color-mix(in srgb, ${theme.colors.accent} 10%, ${theme.colors.surface0})`,
  },
  inner: {},
  dragSurface: {
    position: "relative",
  },
  row: {
    position: "relative",
    height: {
      xs: HEADER_INNER_HEIGHT_MOBILE,
      md: HEADER_INNER_HEIGHT,
    },
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
    userSelect: "none",
  },
  left: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minWidth: 0,
  },
  right: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flexShrink: 0,
  },
  borderless: {
    borderBottomColor: "transparent",
  },
}));
