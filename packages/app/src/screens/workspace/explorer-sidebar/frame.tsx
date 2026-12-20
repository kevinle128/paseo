import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { View, type LayoutChangeEvent } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  FileExplorerCloseGestureContext,
  useCloseFileExplorerGesture,
} from "@/mobile-panels/gestures";
import { useIsMobilePanelActive } from "@/mobile-panels/provider";
import { MobilePanelOverlay } from "@/mobile-panels/presentation";
import { RetainedPanelActivity } from "@/components/retained-panel";
import {
  useWindowChromeCorners,
  useWindowChromeLeadingOffset,
  WindowChromeRootRegion,
} from "@/utils/desktop-window";
import {
  isExplorerRowNarrow,
  resolveExplorerSidebarWidth,
  stepNarrowSidePanel,
  type NarrowSidePanelState,
} from "@/components/explorer-sidebar-layout";
import {
  selectIsExplorerSidebarVisible,
  useWorkspaceLayoutStore,
} from "@/stores/workspace-layout-store";
import { useExplorerGeometry } from "./geometry";
import { NarrowRowSidePanelContext } from "./narrow-row";
import type { ExplorerFrameProps } from "./frame-props";

/**
 * A row too narrow for Side panel plus Main closes its docked Side panel. Opening it then shows it
 * over the whole row, and widening the row restores the dock. Every way of opening the Side panel
 * sets the same pane state, so none of them needs to know about the row width.
 */
function useNarrowRowSidePanel(input: {
  active: boolean;
  persistenceKey: string;
  containerWidth: number;
}): boolean {
  const { active, persistenceKey, containerWidth } = input;
  const narrow = active && isExplorerRowNarrow(containerWidth);
  const paneOpen = useWorkspaceLayoutStore((state) =>
    selectIsExplorerSidebarVisible(state, persistenceKey),
  );
  const stateRef = useRef<NarrowSidePanelState>({ narrow: false, restoreOpen: false });
  useEffect(() => {
    const step = stepNarrowSidePanel(stateRef.current, { narrow, paneOpen });
    stateRef.current = step.state;
    const store = useWorkspaceLayoutStore.getState();
    if (step.action === "hide") store.hideExplorerSidebar(persistenceKey);
    if (step.action === "show") store.showExplorerSidebar(persistenceKey);
  }, [narrow, paneOpen, persistenceKey]);
  return narrow;
}

/**
 * MobilePanelOverlay restarts chrome ownership for a full-window overlay. A dock sits inside its
 * row, so it keeps the row's corners and the rail's offset. The scope renders in both cases so the
 * Side panel host keeps one React position when the presentation changes between dock and overlay.
 */
function SidePanelChromeScope({
  dock,
  dockCorners,
  dockLeadingOffset,
  children,
}: {
  dock: boolean;
  dockCorners: ReturnType<typeof useWindowChromeCorners>;
  dockLeadingOffset: number;
  children: ReactNode;
}) {
  const ownCorners = useWindowChromeCorners();
  const ownLeadingOffset = useWindowChromeLeadingOffset();
  return (
    <WindowChromeRootRegion
      corners={dock ? dockCorners : ownCorners}
      leadingOffset={dock ? dockLeadingOffset : ownLeadingOffset}
    >
      {children}
    </WindowChromeRootRegion>
  );
}

function ExplorerFrameBase({
  children,
  surfaceColor,
  presentation,
  isOpen,
  isWorkspaceActive,
  persistenceKey,
  minWidth,
}: ExplorerFrameProps) {
  const [containerWidth, setContainerWidth] = useState(0);
  const measureContainer = useCallback(({ nativeEvent }: LayoutChangeEvent) => {
    const { width, height } = nativeEvent.layout;
    if (width > 0 && height > 0) setContainerWidth(width);
  }, []);
  const overlay = presentation === "overlay";
  const inheritedCorners = useWindowChromeCorners();
  const inheritedLeadingOffset = useWindowChromeLeadingOffset();
  const settledOpen = useIsMobilePanelActive("file-explorer");
  const active = isWorkspaceActive && (overlay ? settledOpen : isOpen);
  const narrowRow = useNarrowRowSidePanel({
    active: isWorkspaceActive && !overlay,
    persistenceKey,
    containerWidth,
  });
  const resizeEnabled = isWorkspaceActive && !overlay && isOpen && !narrowRow;
  const { gesture, gestureRef } = useCloseFileExplorerGesture(isWorkspaceActive && overlay);
  const storedWidth = useWorkspaceLayoutStore(
    (state) => state.explorerSidebarWidthByWorkspace[persistenceKey],
  );
  const resize = useWorkspaceLayoutStore((state) => state.resizeExplorerSidebar);
  const resolvedWidth = resolveExplorerSidebarWidth({
    requestedWidth: storedWidth,
    containerWidth,
    minWidth,
  });
  const onResize = useCallback(
    (width: number) => {
      if (width === resolvedWidth) return;
      resize(persistenceKey, width);
    },
    [persistenceKey, resize, resolvedWidth],
  );
  const geometry = useExplorerGeometry({
    width: resolvedWidth,
    minWidth,
    containerWidth,
    overlay,
    resizeEnabled,
    onResize,
  });
  return (
    <RetainedPanelActivity active={active}>
      <FileExplorerCloseGestureContext value={gestureRef}>
        <MobilePanelOverlay
          panel="file-explorer"
          closeGesture={gesture}
          presentation={presentation}
          dockVisible={isOpen}
          frameStyle={narrowRow ? styles.narrowRowOverlay : geometry.frameStyle}
          panelStyle={[{ backgroundColor: surfaceColor }, geometry.panelStyle]}
        >
          <View style={styles.content}>
            {resizeEnabled ? geometry.resizeHandle : null}
            <NarrowRowSidePanelContext value={narrowRow}>
              <SidePanelChromeScope
                dock={!overlay}
                dockCorners={inheritedCorners}
                dockLeadingOffset={inheritedLeadingOffset}
              >
                {children}
              </SidePanelChromeScope>
            </NarrowRowSidePanelContext>
          </View>
        </MobilePanelOverlay>
      </FileExplorerCloseGestureContext>
      <View pointerEvents="none" style={styles.measurement} onLayout={measureContainer} />
    </RetainedPanelActivity>
  );
}
export const ExplorerFrame = withUnistyles(ExplorerFrameBase, (theme) => ({
  surfaceColor: theme.colors.surfaceSidebar,
}));
const styles = StyleSheet.create({
  content: { flex: 1, minHeight: 0 },
  // Covers the whole workspace row, so the Main panel of a narrow cell is hidden behind it.
  narrowRowOverlay: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, zIndex: 10 },
  // Measure the workspace row even when the dock is closed. The gesture host stays in its slot.
  measurement: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
});
