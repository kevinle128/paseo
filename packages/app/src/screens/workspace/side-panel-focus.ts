import { useSyncExternalStore } from "react";
import { isWeb } from "@/constants/platform";

type Panel = "main" | "side";

const SIDE_PANEL_SELECTOR = '[data-testid="workspace-explorer-sidebar"]';
const MAIN_PANEL_SELECTOR = '[data-testid^="workspace-pane-"]';

let lastPanel: Panel = "main";
const listeners = new Set<() => void>();

function panelOf(target: EventTarget | null): Panel | null {
  if (!(target instanceof Element)) return null;
  if (target.closest(SIDE_PANEL_SELECTOR)) return "side";
  if (target.closest(MAIN_PANEL_SELECTOR)) return "main";
  return null;
}

if (isWeb && typeof document !== "undefined") {
  document.addEventListener(
    "focusin",
    (event) => {
      const panel = panelOf(event.target);
      if (!panel || panel === lastPanel) return;
      lastPanel = panel;
      for (const listener of listeners) listener();
    },
    true,
  );
}

/** Drops the memory of focus in the Side panel, once the panel is hidden or the workspace changes. */
export function forgetSidePanelFocus(): void {
  if (lastPanel === "main") return;
  lastPanel = "main";
  for (const listener of listeners) listener();
}

/**
 * True when "the current tab" is the Side panel's active tab: keyboard focus is inside the Side
 * panel, or focus sits outside both panels (the Command Center, a dialog) and the Side panel held
 * it last. Tab commands act on the Side panel's active tab then, and on the focused Main pane's
 * otherwise.
 */
export function isSidePanelCurrent(): boolean {
  if (!isWeb || typeof document === "undefined") return false;
  return (panelOf(document.activeElement) ?? lastPanel) === "side";
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Re-renders when the panel that holds the current tab changes. */
export function useIsSidePanelCurrent(): boolean {
  return useSyncExternalStore(subscribe, isSidePanelCurrent, () => false);
}
