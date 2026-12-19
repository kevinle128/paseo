import { EXPLORER_WORKSPACE_MIN_WIDTH } from "@/components/explorer-sidebar-layout";
import { SETTINGS_DESKTOP_SPLIT_MIN_WIDTH } from "@/constants/layout";
import {
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  type LeftSidebarPresentation,
} from "@/stores/panel-store";
import type { DesktopDivisionLayout } from "@/window-layout";

const MIN_DESKTOP_CENTER_WIDTH = 400;

export function resolveDesktopSidebarVisibility(input: {
  chromeEnabled: boolean;
  isCompactLayout: boolean;
  isMounted: boolean;
  isOpen: boolean;
  canShare: boolean;
  divisionLayout?: DesktopDivisionLayout | null;
}): boolean {
  return (
    input.chromeEnabled &&
    !input.isCompactLayout &&
    input.isMounted &&
    (input.divisionLayout != null || (input.isOpen && input.canShare))
  );
}

/**
 * Compact layouts always present navigation as a drawer overlay. Wide layouts dock it when it is
 * visible and fall back to an overlay when the dock is collapsed or yields its width.
 */
export function resolveLeftSidebarPresentation(input: {
  chromeEnabled: boolean;
  isCompactLayout: boolean;
  isFocusModeEnabled: boolean;
  desktopSidebarVisible: boolean;
}): LeftSidebarPresentation {
  if (!input.chromeEnabled) return "hidden";
  if (input.isCompactLayout) return "overlay";
  if (input.isFocusModeEnabled) return "hidden";
  return input.desktopSidebarVisible ? "dock" : "overlay";
}

/**
 * The overlay sidebar starts at the window's left edge, over the workspace's safe-area padding, so
 * its content takes the left inset itself. The dock sits inside app chrome, which already pads it.
 */
export function resolveDesktopSidebarInsetLeft(input: {
  overlay: boolean;
  safeAreaLeft: number;
}): number {
  return input.overlay ? input.safeAreaLeft : 0;
}

/**
 * The overlay sidebar also starts at the window's top edge, over the layout surface's top padding,
 * so it takes the window's top inset. The dock reads the inset the surface leaves its content.
 */
export function resolveDesktopSidebarInsetTop(input: {
  overlay: boolean;
  safeAreaTop: number;
  windowSafeAreaTop: number;
}): number {
  return input.overlay ? input.windowSafeAreaTop : input.safeAreaTop;
}

/**
 * Gap between the window edge and the inset content card (right, bottom, and left when no
 * sidebar sits beside it), and the card's border width on each side.
 */
export const DESKTOP_CONTENT_CARD_INSET = 8;
export const DESKTOP_CONTENT_CARD_BORDER_WIDTH = 1;
export const DESKTOP_CONTENT_CARD_RADIUS = 10;

/** Horizontal width the content card takes from the window beside the sidebar. */
export const DESKTOP_CONTENT_CARD_HORIZONTAL_CHROME =
  DESKTOP_CONTENT_CARD_INSET + 2 * DESKTOP_CONTENT_CARD_BORDER_WIDTH;

/**
 * The width the docked sidebar and the content card share: the safe viewport, less the card's
 * inset and borders when the card exists. The dock decision, the rendered sidebar width and the
 * resize clamp all read this one value.
 */
export function resolveDesktopSidebarViewportWidth(input: {
  windowWidth: number;
  insetLeft: number;
  insetRight: number;
  windowHeaderRendered: boolean;
}): number {
  const safeWidth = input.windowWidth - input.insetLeft - input.insetRight;
  return input.windowHeaderRendered
    ? safeWidth - DESKTOP_CONTENT_CARD_HORIZONTAL_CHROME
    : safeWidth;
}

/** Width of the icon rail a closed docked sidebar leaves beside the content card. */
export const SIDEBAR_RAIL_WIDTH = 52;

/**
 * The rail shows when the user closed the sidebar. A sidebar that is open but yields its width
 * to a narrow window shows no rail.
 */
export function resolveSidebarRailVisible(input: {
  windowHeaderRendered: boolean;
  isOpen: boolean;
}): boolean {
  return input.windowHeaderRendered && !input.isOpen;
}

/**
 * The shared window header row sits level with the window controls and holds the sidebar toggle,
 * so it takes the top corners. Without the row, the sidebar owns the top-left corner when it
 * is docked beside the controls, and the content takes the rest.
 */
export function resolveDesktopAppChromeLayout(input: {
  windowHeaderRendered: boolean;
  desktopSidebarRendered: boolean;
  hasTopLeftWindowControls: boolean;
}) {
  if (input.windowHeaderRendered) {
    return { sidebarCorners: "none" as const, contentCorners: "none" as const };
  }
  const sidebarOwnsTopLeft = input.desktopSidebarRendered && input.hasTopLeftWindowControls;
  return {
    sidebarCorners: sidebarOwnsTopLeft ? ("top-left" as const) : ("none" as const),
    contentCorners: sidebarOwnsTopLeft ? ("top-right" as const) : ("both" as const),
  };
}

function resolveDesktopPanelWidth(input: {
  requestedWidth: number;
  viewportWidth: number;
  minimumWidth: number;
  maximumWidth: number;
}): number {
  "worklet";
  const maximumVisibleWidth = Math.max(
    input.minimumWidth,
    Math.min(input.maximumWidth, input.viewportWidth - MIN_DESKTOP_CENTER_WIDTH),
  );
  return Math.max(input.minimumWidth, Math.min(maximumVisibleWidth, input.requestedWidth));
}

export function resolveDesktopSidebarWidth(input: {
  requestedWidth: number;
  viewportWidth: number;
}): number {
  "worklet";
  return resolveDesktopPanelWidth({
    ...input,
    minimumWidth: MIN_SIDEBAR_WIDTH,
    maximumWidth: MAX_SIDEBAR_WIDTH,
  });
}

export function resolveDesktopAppContentMinimum(input: {
  isSettingsRoute: boolean;
  explorerVisible?: boolean;
}): number {
  if (input.isSettingsRoute) return SETTINGS_DESKTOP_SPLIT_MIN_WIDTH;
  return input.explorerVisible ? EXPLORER_WORKSPACE_MIN_WIDTH : 0;
}

export function canDesktopAppSidebarShare(input: {
  contentMinimumWidth: number;
  requestedSidebarWidth: number;
  viewportWidth: number;
}): boolean {
  return (
    input.viewportWidth -
      resolveDesktopSidebarWidth({
        requestedWidth: input.requestedSidebarWidth,
        viewportWidth: input.viewportWidth,
      }) >=
    input.contentMinimumWidth
  );
}

export function resolveSidebarActivity(
  visible: boolean,
  compact: boolean,
  mobileActive: boolean,
): boolean {
  return visible && (!compact || mobileActive);
}
