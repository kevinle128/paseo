import type { ReactElement, ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { TitlebarDragSurface } from "@/components/desktop/titlebar-drag-surface";
import { WindowSidebarMenuToggle } from "@/components/headers/sidebar-menu-toggle";
import { SIDEBAR_RAIL_WIDTH } from "@/components/desktop-sidebar-layout";
import { HEADER_INNER_HEIGHT } from "@/constants/layout";

/**
 * The rail's chrome. The top band is part of the workspace header row: same height and
 * background, with the header's bottom border running across it. The body below uses the sidebar
 * background and carries the rail's one right border, which starts at the band's bottom border so
 * it never crosses the header row.
 */
export function SidebarRailFrame({
  showToggle,
  children,
}: {
  /** Puts the sidebar toggle in the band, when no window-level toggle sits beside the lights. */
  showToggle: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <View style={styles.rail} testID="sidebar-rail">
      <TitlebarDragSurface style={styles.band} testID="sidebar-rail-band">
        {showToggle ? (
          <View style={styles.toggleSlot}>
            <WindowSidebarMenuToggle style={styles.toggle} />
          </View>
        ) : null}
      </TitlebarDragSurface>
      <View style={styles.body} testID="sidebar-rail-body">
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  rail: { width: SIDEBAR_RAIL_WIDTH },
  band: {
    height: HEADER_INNER_HEIGHT,
    backgroundColor: theme.colors.surface0,
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
  },
  toggleSlot: { flex: 1, alignItems: "center", justifyContent: "center" },
  toggle: { marginLeft: 0 },
  body: {
    flex: 1,
    alignItems: "center",
    paddingVertical: theme.spacing[2],
    backgroundColor: theme.colors.surfaceSidebar,
    borderRightWidth: theme.borderWidth[1],
    borderRightColor: theme.colors.border,
  },
}));
