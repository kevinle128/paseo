import { createContext, useContext, type ReactNode } from "react";

/** True while the Side panel covers a row too narrow to dock it. */
export const NarrowRowSidePanelContext = createContext(false);

export function useIsNarrowRowSidePanel(): boolean {
  return useContext(NarrowRowSidePanelContext);
}

/**
 * A docked Side panel takes only the row's top-right corner. A narrow one covers the whole row, so
 * it takes whatever corners the row owns, such as the traffic lights over the top-left cell.
 */
export function resolveSidePanelChromeCorners(narrow: boolean): "both" | "top-right" {
  return narrow ? "both" : "top-right";
}

/**
 * The covering Side panel hides the Main header that holds the toggle, so its own header carries
 * one. A docked panel keeps the toggle where it already is, so no second toggle appears.
 */
export function resolveDockHeaderAction(input: {
  narrow: boolean;
  dockAction?: ReactNode;
  narrowAction?: ReactNode;
}): ReactNode {
  return input.narrow && input.narrowAction ? input.narrowAction : input.dockAction;
}
