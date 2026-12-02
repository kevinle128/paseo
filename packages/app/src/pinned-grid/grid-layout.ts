import type { WorkspacePresence } from "@/screens/workspace/workspace-presence";

/** A row dragged below this height collapses to 0, so the row next to it fills the space. */
export const MIN_GRID_ROW_HEIGHT = 48;

/**
 * The cell that owns input. Local focus wins because it changes in the same commit as the click,
 * while the route follows afterwards. A local key that is no longer a cell falls back to the route.
 */
export function resolveGridFocusedKey(input: {
  localFocusedKey: string | null;
  routeKey: string | null;
  cellKeys: readonly string[];
}): string | null {
  const { localFocusedKey, routeKey, cellKeys } = input;
  if (localFocusedKey !== null && cellKeys.includes(localFocusedKey)) {
    return localFocusedKey;
  }
  return routeKey !== null && cellKeys.includes(routeKey) ? routeKey : null;
}

/**
 * Presence of one deck entry while the grid shows. Every visible cell that does not own input is
 * `reduced`; a maximized cell covers the others, which stay mounted as `hidden`.
 */
export function resolveGridCellPresence(input: {
  key: string;
  isCell: boolean;
  focusedKey: string | null;
  maximizedKey: string | null;
}): WorkspacePresence {
  const { key, isCell, focusedKey, maximizedKey } = input;
  if (!isCell) {
    return "hidden";
  }
  if (maximizedKey !== null) {
    return key === maximizedKey ? "focused" : "hidden";
  }
  return key === focusedKey ? "focused" : "reduced";
}

/**
 * The scroll offset that brings a cell into view, or null when it is already fully visible.
 * Used when focus moves to a cell from outside the grid, such as a sidebar click.
 */
export function resolveScrollToCell(input: {
  cellTop: number;
  cellHeight: number;
  scrollTop: number;
  viewportHeight: number;
}): number | null {
  const { cellTop, cellHeight, scrollTop, viewportHeight } = input;
  const cellBottom = cellTop + cellHeight;
  if (cellTop >= scrollTop && cellBottom <= scrollTop + viewportHeight) {
    return null;
  }
  if (cellHeight >= viewportHeight || cellTop < scrollTop) {
    return Math.max(0, cellTop);
  }
  return Math.max(0, cellBottom - viewportHeight);
}

export type GridChromeCorners = "both" | "top-left" | "top-right" | "none";

/**
 * Which window corners a cell touches, so only the first visible row reserves room for the window
 * controls. A maximized cell covers the whole area and owns both corners.
 */
export function resolveCellChromeCorners(input: {
  index: number;
  columns: number;
  isMaximized: boolean;
  rowHeights?: readonly number[];
}): GridChromeCorners {
  if (input.isMaximized) {
    return "both";
  }
  const topRow = input.rowHeights
    ? Math.max(
        0,
        input.rowHeights.findIndex((height) => height > 0),
      )
    : 0;
  const row = Math.floor(input.index / input.columns);
  const column = input.index % input.columns;
  const topLeft = row === topRow && column === 0;
  const topRight = row === topRow && column === input.columns - 1;
  if (topLeft && topRight) {
    return "both";
  }
  if (topLeft) {
    return "top-left";
  }
  return topRight ? "top-right" : "none";
}

export interface GridSlots {
  /** Geometry slot of each cell key. */
  slotIndexByKey: Map<string, number>;
  /** Slot the dragged cell would take on drop, or null when nothing is dragged. */
  dropSlotIndex: number | null;
}

/**
 * Assigns a geometry slot to every cell. A preview order moves cells between slots only; a key
 * that the preview does not name keeps its committed slot, so no cell ever lacks a rect.
 */
export function resolveGridSlots(input: {
  cellKeys: readonly string[];
  previewOrder: readonly string[] | null;
  draggedKey?: string | null;
}): GridSlots {
  const { cellKeys, previewOrder, draggedKey } = input;
  const slotIndexByKey = new Map(cellKeys.map((key, index) => [key, index]));
  if (previewOrder) {
    applyPreview(slotIndexByKey, previewOrder);
  }
  const dropped = draggedKey ? slotIndexByKey.get(draggedKey) : undefined;
  return { slotIndexByKey, dropSlotIndex: dropped ?? null };
}

function applyPreview(slotIndexByKey: Map<string, number>, previewOrder: readonly string[]) {
  let slot = 0;
  for (const key of previewOrder) {
    if (slotIndexByKey.has(key)) {
      slotIndexByKey.set(key, slot);
      slot += 1;
    }
  }
}
