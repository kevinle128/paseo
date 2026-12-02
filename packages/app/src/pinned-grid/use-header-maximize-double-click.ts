import { useEffect, type RefObject } from "react";
import type { View } from "react-native";
import { isWeb } from "@/constants/platform";
import { useWorkspaceGridCell } from "./grid-cell-context";

// Controls the header double-click must leave alone, so a double-click on a button does nothing.
export const HEADER_INTERACTIVE_SELECTOR =
  'button, a, input, textarea, select, [role="button"], [role="menuitem"], [tabindex]:not([tabindex="-1"])';

/**
 * A grid cell header maximizes the cell on double-click, and a second double-click restores it.
 * Native handlers cannot see nested controls, so the DOM listener skips targets inside interactive
 * elements, except elements that match `allowSelector` (the tab chips of a tab row).
 */
export function useHeaderMaximizeDoubleClick(
  ref: RefObject<View | null>,
  allowSelector?: string,
): void {
  const toggleMaximize = useWorkspaceGridCell()?.toggleMaximize ?? null;
  useEffect(() => {
    const node: unknown = ref.current;
    if (!isWeb || !toggleMaximize || !(node instanceof HTMLElement)) {
      return undefined;
    }
    const handleDoubleClick = (event: MouseEvent) => {
      const target = event.target;
      const control =
        target instanceof Element ? target.closest(HEADER_INTERACTIVE_SELECTOR) : null;
      if (control && !(allowSelector && control.matches(allowSelector))) {
        return;
      }
      toggleMaximize();
    };
    node.addEventListener("dblclick", handleDoubleClick);
    return () => node.removeEventListener("dblclick", handleDoubleClick);
  }, [allowSelector, ref, toggleMaximize]);
}
