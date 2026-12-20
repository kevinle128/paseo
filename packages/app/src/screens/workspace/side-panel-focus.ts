import { isWeb } from "@/constants/platform";

/**
 * True while keyboard focus is inside a Side panel. Tab commands that act on "the current tab" use
 * the Side panel's active tab then, and the focused Main pane's otherwise.
 */
export function isKeyboardFocusInSidePanel(): boolean {
  if (!isWeb || typeof document === "undefined") return false;
  const active = document.activeElement;
  return (
    active instanceof Element &&
    active.closest('[data-testid="workspace-explorer-sidebar"]') !== null
  );
}
