import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { View, type ViewProps } from "react-native";
import { DESKTOP_TRAFFIC_LIGHT_HEIGHT, DESKTOP_TRAFFIC_LIGHT_WIDTH } from "@/constants/layout";
import type { DesktopWindowChromeMode } from "@/desktop/host";
import { desktopWindowChromeHost } from "@/desktop/window-chrome-host";
import {
  getDesktopWindowControlsPresentation,
  getDesktopWindowControlsWidth,
} from "@/desktop/window-chrome-presentation";
import { useTopBand, type TopBand } from "@/window-layout";

export type WindowChromeCorners = "none" | "top-left" | "top-right" | "both";
type WindowChromeSafeAreaPlacement = "inline" | "below";

interface WindowChromeCornerObstruction {
  width: number;
  height: number;
}

interface WindowChromeObstruction {
  topLeft: WindowChromeCornerObstruction | null;
  topRight: WindowChromeCornerObstruction | null;
}

export type WindowChromeCorner = "top-left" | "top-right";

type WindowChromeSafeAreaStyle = { height: number } | { paddingLeft: number; paddingRight: number };

const EMPTY_OBSTRUCTION: WindowChromeObstruction = { topLeft: null, topRight: null };
const WindowChromeContext = createContext<WindowChromeObstruction>(EMPTY_OBSTRUCTION);
const WindowChromeCornersContext = createContext<WindowChromeCorners>("none");
// Width of a column beside the window edge that already clears the start of the top-left
// obstruction (the closed sidebar's icon rail), so the surface right of it pads by the rest.
const WindowChromeLeadingOffsetContext = createContext(0);
const DesktopWindowChromeContext = createContext<{
  mode: DesktopWindowChromeMode | null;
  isFullscreen: boolean;
  isMaximized: boolean;
}>({ mode: null, isFullscreen: false, isMaximized: false });

// True while the sidebar rail is on screen. Without a window-level toggle beside left window
// controls, the rail's top band holds the one real sidebar toggle, so headers show none.
const SidebarRailVisibleContext = createContext(false);
export const SidebarRailVisibleProvider = SidebarRailVisibleContext.Provider;
export function useSidebarRailVisible(): boolean {
  return useContext(SidebarRailVisibleContext);
}

// A screen that fills the whole content area (the new-workspace fullscreen composer) hides the
// sidebar rail: the sidebar toggle is hidden there too, so the rail would have no way back.
let sidebarRailSuppressions = 0;
const sidebarRailSuppressionListeners = new Set<() => void>();

function subscribeSidebarRailSuppression(listener: () => void): () => void {
  sidebarRailSuppressionListeners.add(listener);
  return () => sidebarRailSuppressionListeners.delete(listener);
}

function isSidebarRailSuppressedSnapshot(): boolean {
  return sidebarRailSuppressions > 0;
}

export function useIsSidebarRailSuppressed(): boolean {
  return useSyncExternalStore(
    subscribeSidebarRailSuppression,
    isSidebarRailSuppressedSnapshot,
    isSidebarRailSuppressedSnapshot,
  );
}

export function useSuppressSidebarRail(active: boolean): void {
  useLayoutEffect(() => {
    if (!active) return;
    sidebarRailSuppressions += 1;
    for (const listener of sidebarRailSuppressionListeners) listener();
    return () => {
      sidebarRailSuppressions -= 1;
      for (const listener of sidebarRailSuppressionListeners) listener();
    };
  }, [active]);
}

function windowChromeCornersFromFlags(topLeft: boolean, topRight: boolean): WindowChromeCorners {
  if (topLeft && topRight) return "both";
  if (topLeft) return "top-left";
  if (topRight) return "top-right";
  return "none";
}

export function windowChromeCornersInclude(
  corners: WindowChromeCorners,
  corner: WindowChromeCorner,
): boolean {
  return corners === "both" || corners === corner;
}

export function resolveHasOwnedWindowChromeObstruction(input: {
  obstruction: WindowChromeObstruction;
  corners: WindowChromeCorners;
  corner: WindowChromeCorner;
}): boolean {
  if (!windowChromeCornersInclude(input.corners, input.corner)) return false;
  return input.corner === "top-left"
    ? input.obstruction.topLeft !== null
    : input.obstruction.topRight !== null;
}

export function useHasWindowChromeObstruction(corner: WindowChromeCorner): boolean {
  const obstruction = useContext(WindowChromeContext);
  return corner === "top-left" ? obstruction.topLeft !== null : obstruction.topRight !== null;
}

export function intersectWindowChromeCorners(
  inherited: WindowChromeCorners,
  declared: WindowChromeCorners,
): WindowChromeCorners {
  const inheritedTopLeft = inherited === "top-left" || inherited === "both";
  const inheritedTopRight = inherited === "top-right" || inherited === "both";
  const declaredTopLeft = declared === "top-left" || declared === "both";
  const declaredTopRight = declared === "top-right" || declared === "both";
  return windowChromeCornersFromFlags(
    inheritedTopLeft && declaredTopLeft,
    inheritedTopRight && declaredTopRight,
  );
}

export function resolveChildWindowChromeCorners(input: {
  corners: WindowChromeCorners;
  direction: "horizontal" | "vertical";
  isFirst: boolean;
  isLast: boolean;
}): WindowChromeCorners {
  if (input.direction === "vertical") return input.isFirst ? input.corners : "none";
  return intersectWindowChromeCorners(
    input.corners,
    windowChromeCornersFromFlags(input.isFirst, input.isLast),
  );
}

export function removeWindowChromeCorner(
  corners: WindowChromeCorners,
  corner: WindowChromeCorner,
): WindowChromeCorners {
  if (!windowChromeCornersInclude(corners, corner)) return corners;
  if (corners !== "both") return "none";
  return corner === "top-left" ? "top-right" : "top-left";
}

/** Desktop window controls, or the system region a native top band gives way to. */
export function resolveWindowChromeObstruction(input: {
  mode: DesktopWindowChromeMode | null;
  isFullscreen: boolean;
  topBand: TopBand | null;
}): WindowChromeObstruction {
  if (input.topBand?.trailingObstruction) {
    return { topLeft: null, topRight: input.topBand.trailingObstruction };
  }
  if (!input.mode || input.isFullscreen) return EMPTY_OBSTRUCTION;
  if (input.mode === "native-mac") {
    return {
      topLeft: { width: DESKTOP_TRAFFIC_LIGHT_WIDTH, height: DESKTOP_TRAFFIC_LIGHT_HEIGHT },
      topRight: null,
    };
  }
  const presentation = getDesktopWindowControlsPresentation(input.mode);
  return {
    topLeft: null,
    topRight: {
      width: getDesktopWindowControlsWidth(input.mode),
      height: presentation.railHeight,
    },
  };
}

export function resolveWindowChromeSafeArea(input: {
  obstruction: WindowChromeObstruction;
  corners: WindowChromeCorners;
  placement: WindowChromeSafeAreaPlacement;
  leadingOffset?: number;
}): WindowChromeSafeAreaStyle {
  const ownsTopLeft = input.corners === "top-left" || input.corners === "both";
  const ownsTopRight = input.corners === "top-right" || input.corners === "both";
  const topLeft = ownsTopLeft ? input.obstruction.topLeft : null;
  const topRight = ownsTopRight ? input.obstruction.topRight : null;
  if (input.placement === "below") {
    return { height: Math.max(topLeft?.height ?? 0, topRight?.height ?? 0) };
  }
  const paddingLeft = Math.max(0, (topLeft?.width ?? 0) - (input.leadingOffset ?? 0));
  return { paddingLeft: topLeft ? paddingLeft : 0, paddingRight: topRight?.width ?? 0 };
}

export function WindowChromeProvider({ children }: { children: ReactNode }) {
  const chrome = useSyncExternalStore(
    desktopWindowChromeHost.subscribe,
    desktopWindowChromeHost.getSnapshot,
    desktopWindowChromeHost.getSnapshot,
  );
  const topBand = useTopBand();
  const obstruction = useMemo(
    () =>
      resolveWindowChromeObstruction({
        mode: chrome.mode,
        isFullscreen: chrome.isFullscreen,
        topBand,
      }),
    [chrome.mode, chrome.isFullscreen, topBand],
  );
  return (
    <DesktopWindowChromeContext.Provider value={chrome}>
      <WindowChromeContext.Provider value={obstruction}>
        <WindowChromeCornersContext.Provider value="both">
          {children}
        </WindowChromeCornersContext.Provider>
      </WindowChromeContext.Provider>
    </DesktopWindowChromeContext.Provider>
  );
}

export function useCustomDesktopWindowControls(): {
  visible: boolean;
  mode: "custom-windows" | "custom-linux" | null;
  isMaximized: boolean;
} {
  const chrome = useContext(DesktopWindowChromeContext);
  const customMode =
    chrome.mode === "custom-windows" || chrome.mode === "custom-linux" ? chrome.mode : null;
  return {
    visible: customMode !== null && !chrome.isFullscreen,
    mode: customMode,
    isMaximized: chrome.isMaximized,
  };
}

/** Narrows inherited corner ownership to the corners occupied by this child surface. */
export function WindowChromeRegion({
  corners,
  leadingOffset,
  children,
}: {
  corners: WindowChromeCorners;
  /** Width of a column to the left that already clears the start of the top-left obstruction. */
  leadingOffset?: number;
  children: ReactNode;
}) {
  const inheritedCorners = useContext(WindowChromeCornersContext);
  const inheritedOffset = useContext(WindowChromeLeadingOffsetContext);
  const ownedCorners = intersectWindowChromeCorners(inheritedCorners, corners);
  return (
    <WindowChromeCornersContext.Provider value={ownedCorners}>
      <WindowChromeLeadingOffsetContext.Provider value={leadingOffset ?? inheritedOffset}>
        {children}
      </WindowChromeLeadingOffsetContext.Provider>
    </WindowChromeCornersContext.Provider>
  );
}

/** Restarts ownership for a new physical viewport such as a Modal or full-window overlay. */
export function WindowChromeRootRegion({
  corners,
  leadingOffset = 0,
  children,
}: {
  corners: WindowChromeCorners;
  leadingOffset?: number;
  children: ReactNode;
}) {
  return (
    <WindowChromeCornersContext.Provider value={corners}>
      <WindowChromeLeadingOffsetContext.Provider value={leadingOffset}>
        {children}
      </WindowChromeLeadingOffsetContext.Provider>
    </WindowChromeCornersContext.Provider>
  );
}

export function useWindowChromeCorners(): WindowChromeCorners {
  return useContext(WindowChromeCornersContext);
}

export function useWindowChromeLeadingOffset(): number {
  return useContext(WindowChromeLeadingOffsetContext);
}

export function useOwnsWindowChromeCorner(corner: WindowChromeCorner): boolean {
  const corners = useContext(WindowChromeCornersContext);
  return windowChromeCornersInclude(corners, corner);
}

export function useHasOwnedWindowChromeObstruction(corner: WindowChromeCorner): boolean {
  const obstruction = useContext(WindowChromeContext);
  const corners = useContext(WindowChromeCornersContext);
  return resolveHasOwnedWindowChromeObstruction({ obstruction, corners, corner });
}

type WindowChromeSafeAreaProps = ViewProps & {
  placement: WindowChromeSafeAreaPlacement;
  horizontalPadding?: number;
};

export function WindowChromeSafeArea({
  placement,
  horizontalPadding = 0,
  style,
  ...props
}: WindowChromeSafeAreaProps) {
  const obstruction = useContext(WindowChromeContext);
  const corners = useContext(WindowChromeCornersContext);
  const leadingOffset = useContext(WindowChromeLeadingOffsetContext);
  const safeAreaStyle = useMemo(() => {
    const resolved = resolveWindowChromeSafeArea({
      obstruction,
      corners,
      placement,
      leadingOffset,
    });
    if (placement === "below") return resolved;
    const paddingLeft = "paddingLeft" in resolved ? resolved.paddingLeft : 0;
    const paddingRight = "paddingRight" in resolved ? resolved.paddingRight : 0;
    return {
      paddingLeft: paddingLeft + horizontalPadding,
      paddingRight: paddingRight + horizontalPadding,
    };
  }, [corners, horizontalPadding, leadingOffset, obstruction, placement]);
  const combinedStyle = useMemo(() => [style, safeAreaStyle], [safeAreaStyle, style]);
  return <View {...props} style={combinedStyle} />;
}
