import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef } from "react";
import { isWeb } from "@/constants/platform";
import { getDesktopHost } from "@/desktop/host";
import { type ActionDeclined, useActionHandler, useActionRegistry } from "@/actions";
import { hasActiveOverlay } from "@/keyboard";
import { ARROW_OWNING_CONTROL_SELECTOR, resolveKeyboardFocusScope } from "@/keyboard/focus-scope";
import {
  focusWorkspaceCell,
  type ActiveWorkspaceSelection,
} from "@/stores/navigation-active-workspace-store";
import { getWorkspaceSelectionKey } from "@/screens/workspace/workspace-deck-retention";
import { requestCellReveal } from "./cell-reveal-request";
import { cancelComposerFocusRequest, requestComposerFocus } from "./composer-focus-request";
import { focusGridCellFrame } from "./grid-cell-frame";
import { INITIAL_GRID_FOCUS, reduceGridFocus } from "./grid-focus";
import { resolveGridFocusedKey } from "./grid-layout";
import { resolveGridNeighbor, type GridDirection } from "./grid-navigation";
import { INITIAL_MAXIMIZE_STATE, reduceMaximize } from "./maximize-state";

const DECLINED: ActionDeclined = { handled: false };

const FOCUS_ACTION_DIRECTIONS: Record<string, GridDirection> = {
  "paseo/workspace.cell.focus.left": "left",
  "paseo/workspace.cell.focus.right": "right",
  "paseo/workspace.cell.focus.up": "up",
  "paseo/workspace.cell.focus.down": "down",
};

// Controls that use Enter themselves. A key pressed while one has DOM focus belongs to it, so the
// grid shortcuts leave it alone.
const ENTER_OWNING_CONTROL_SELECTOR = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "[contenteditable]",
  '[role="button"]',
  '[role="link"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="slider"]',
  // A spreadsheet preview moves its selection down with Enter.
  '[role="grid"]',
].join(",");

// The global arrow selector skips `contenteditable="false"`, but the read-only source view renders
// that way and still scrolls with the arrows, so the grid keeps every contenteditable element.
const GRID_ARROW_OWNING_CONTROL_SELECTOR = `${ARROW_OWNING_CONTROL_SELECTOR},[contenteditable]`;

const COMPOSER_SELECTOR = "[data-testid='message-input-root']";
const TERMINAL_SELECTOR = "[data-testid='terminal-surface'], .xterm";

function isFocusWithin(selector: string): boolean {
  if (!isWeb || typeof document === "undefined") {
    return false;
  }
  const active = document.activeElement;
  return active instanceof Element && active.closest(selector) !== null;
}

/** True when the plain Enter or arrow key is free for grid navigation. */
function isKeyFreeForGridNavigation(key: "arrow" | "enter"): boolean {
  if (!isWeb || typeof document === "undefined") {
    return false;
  }
  const selector =
    key === "arrow" ? GRID_ARROW_OWNING_CONTROL_SELECTOR : ENTER_OWNING_CONTROL_SELECTOR;
  const active = document.activeElement;
  return !(active instanceof Element) || !active.closest(selector);
}

/**
 * Focus and maximize state of the pinned grid. Both are local state that changes in the same
 * commit as the click. The route follows through `focusWorkspaceCell`, and a route change that
 * starts outside the grid (a sidebar click) is mirrored back here.
 */
export function useGridFocus(input: {
  activeKey: string | null;
  /** Every pinned workspace key, whether or not the grid shows. */
  pinnedKeys: string[];
  /** The grid that shows right now, or null in the single layout. */
  grid: { cells: ActiveWorkspaceSelection[]; columns: number } | null;
}) {
  const { activeKey, pinnedKeys, grid } = input;
  const cells = grid ? grid.cells : null;
  const columns = grid ? grid.columns : null;
  const actionRegistry = useActionRegistry();
  const [focusState, dispatchFocus] = useReducer(reduceGridFocus, INITIAL_GRID_FOCUS);
  const [maximizeState, dispatchMaximize] = useReducer(reduceMaximize, INITIAL_MAXIMIZE_STATE);
  const cellKeys = useMemo(() => (cells ? cells.map(getWorkspaceSelectionKey) : []), [cells]);

  useLayoutEffect(() => {
    if (activeKey === null) {
      return;
    }
    dispatchFocus({ type: "route-changed", key: activeKey });
    dispatchMaximize({ type: "route-changed", key: activeKey });
  }, [activeKey]);
  useLayoutEffect(() => {
    dispatchFocus({ type: "cells-changed", keys: pinnedKeys });
    dispatchMaximize({ type: "cells-changed", keys: pinnedKeys });
  }, [pinnedKeys]);

  const focusedKey = cells
    ? resolveGridFocusedKey({
        localFocusedKey: focusState.focusedKey,
        routeKey: activeKey,
        cellKeys,
      })
    : null;
  const maximizedKey =
    cells && maximizeState.maximizedKey !== null && cellKeys.includes(maximizeState.maximizedKey)
      ? maximizeState.maximizedKey
      : null;

  const focusedKeyRef = useRef<string | null>(focusedKey);
  focusedKeyRef.current = focusedKey;
  const activeKeyRef = useRef<string | null>(activeKey);
  activeKeyRef.current = activeKey;
  const gridFocusedKeyRef = useRef<string | null>(null);
  const selectionByKeyRef = useRef(new Map<string, ActiveWorkspaceSelection>());
  selectionByKeyRef.current = useMemo(
    () => new Map((cells ?? []).map((cell) => [getWorkspaceSelectionKey(cell), cell])),
    [cells],
  );

  /** Returns true when the call moved focus to the cell. */
  const focusCell = useCallback((key: string): boolean => {
    if (focusedKeyRef.current === key) {
      return false;
    }
    focusedKeyRef.current = key;
    dispatchFocus({ type: "pointer-down", key });
    const selection = selectionByKeyRef.current.get(key);
    if (selection && activeKeyRef.current !== key) {
      // Marks the route change that follows as grid-initiated, so it does not scroll.
      gridFocusedKeyRef.current = key;
      focusWorkspaceCell(selection);
    }
    return true;
  }, []);
  const toggleMaximize = useCallback(
    (key: string) => {
      focusCell(key);
      dispatchMaximize({ type: "toggle", key });
    },
    [focusCell],
  );

  useActionHandler(
    "paseo/workspace.cell.maximize.toggle",
    () => {
      const key = focusedKeyRef.current;
      if (key === null) {
        return DECLINED;
      }
      dispatchMaximize({ type: "toggle", key });
    },
    { enabled: cells !== null },
  );

  // Cmd/Ctrl +, = and - share keys with window zoom. The handler claims them for the whole time a
  // grid shows, even when there is nothing to do, so plain web never zooms the page under a grid.
  useActionHandler(
    ["paseo/workspace.cell.maximize.set", "paseo/workspace.cell.maximize.restore"],
    (invocation) => {
      const key = focusedKeyRef.current;
      if (invocation.actionId === "paseo/workspace.cell.maximize.restore") {
        dispatchMaximize({ type: "restore" });
      } else if (key !== null) {
        dispatchMaximize({ type: "maximize", key });
      }
    },
    { enabled: cells !== null },
  );

  const cellKeysRef = useRef(cellKeys);
  cellKeysRef.current = cellKeys;
  const columnsRef = useRef(columns);
  columnsRef.current = columns;
  const maximizedKeyRef = useRef(maximizedKey);
  maximizedKeyRef.current = maximizedKey;

  useActionHandler(
    Object.keys(FOCUS_ACTION_DIRECTIONS),
    (invocation) => {
      const direction = FOCUS_ACTION_DIRECTIONS[invocation.actionId];
      const key = focusedKeyRef.current;
      const gridColumns = columnsRef.current;
      // A maximized cell has no neighbor on screen, and the keys then keep their normal meaning.
      if (!direction || key === null || gridColumns === null || maximizedKeyRef.current !== null) {
        return DECLINED;
      }
      // The composer and terminals are the text surfaces where the keys act, so the user can
      // switch cells while typing. Any other control that moves with the arrows keeps them.
      // When this handler does not act, the key reaches the terminal or the editor unchanged.
      const fromComposer = isFocusWithin(COMPOSER_SELECTOR);
      const fromTerminal = isFocusWithin(TERMINAL_SELECTOR);
      if (
        hasActiveOverlay() ||
        (!fromComposer && !fromTerminal && !isKeyFreeForGridNavigation("arrow"))
      ) {
        return DECLINED;
      }
      const keys = cellKeysRef.current;
      const nextIndex = resolveGridNeighbor({
        count: keys.length,
        columns: gridColumns,
        index: keys.indexOf(key),
        direction,
      });
      const nextKey = nextIndex === null ? undefined : keys[nextIndex];
      if (nextKey === undefined) {
        return DECLINED;
      }
      focusCell(nextKey);
      requestCellReveal(nextKey);
      focusGridCellFrame(nextKey);
      // The draft of the cell left behind stays in the draft store. The new cell is not focused
      // yet, so its composer takes the request when it becomes active.
      if (fromComposer) {
        requestComposerFocus();
      } else {
        cancelComposerFocusRequest();
      }
    },
    { enabled: cells !== null },
  );

  // Enter focuses the composer of the focused cell. It rides on the dictation confirm action: the
  // composer's handler runs first and takes the key while dictation is on, and this unscoped
  // handler gets what it declines. Only the plain cell frame owns the key, so text fields,
  // terminals and browser panes keep Enter, and Normal mode is unchanged.
  useActionHandler("paseo/message-input.dictation-confirm", () => {
    if (
      columnsRef.current !== null &&
      focusedKeyRef.current !== null &&
      !hasActiveOverlay() &&
      resolveKeyboardFocusScope({ target: document.activeElement, commandCenterOpen: false }) ===
        "other" &&
      isKeyFreeForGridNavigation("enter") &&
      actionRegistry.dispatch("paseo/message-input.focus")
    ) {
      return;
    }
    return DECLINED;
  });

  // While a grid shows, window zoom must not take Cmd/Ctrl +, = and -. Electron disables its zoom
  // menu items; plain web is covered by the handler above claiming the keys.
  const gridShows = cells !== null;
  useEffect(() => {
    if (!gridShows) {
      return undefined;
    }
    const menu = getDesktopHost()?.menu;
    void menu?.setGridZoomKeys?.(true);
    return () => {
      void menu?.setGridZoomKeys?.(false);
    };
  }, [gridShows]);

  return { cellKeys, focusedKey, maximizedKey, gridFocusedKeyRef, focusCell, toggleMaximize };
}
