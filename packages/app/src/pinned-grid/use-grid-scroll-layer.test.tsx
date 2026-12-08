/**
 * @vitest-environment jsdom
 */
import { act } from "@testing-library/react";
import { createRef, useRef, type RefObject } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markSmoothReveal, requestCellReveal } from "./cell-reveal-request";
import type { GridCellRect } from "./geometry";
import { createGridScrollSignal, type GridScrollSignal } from "./grid-scroll-signal";
import { useGridScrollLayer } from "./use-grid-scroll-layer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Harness({
  deckRef,
  activeKey,
  cellRects,
  signal,
  resetRowScales,
}: {
  deckRef: RefObject<HTMLDivElement | null>;
  activeKey: string | null;
  cellRects: Map<string, GridCellRect>;
  signal: GridScrollSignal;
  resetRowScales: () => void;
}) {
  const gridFocusedKeyRef = useRef<string | null>(null);
  useGridScrollLayer({
    deckRef: deckRef as unknown as RefObject<View | null>,
    isGrid: true,
    maximizedKey: null,
    activeKey,
    gridFocusedKeyRef,
    cellRects,
    viewportHeight: 600,
    signal,
    resetRowScales,
  });
  return null;
}

describe("useGridScrollLayer", () => {
  let container: HTMLDivElement;
  let deck: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    deck = document.createElement("div");
    deck.scrollTo = vi.fn(({ top }: ScrollToOptions) => {
      if (typeof top === "number") {
        deck.scrollTop = top;
      }
    }) as unknown as typeof deck.scrollTo;
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
  });

  it("scrolls an off-screen cell in a collapsed row into view after rows reopen", () => {
    const signal = createGridScrollSignal();
    const resetRowScales = vi.fn();
    const deckRef = createRef<HTMLDivElement>();
    deckRef.current = deck;
    const collapsedRects = new Map<string, GridCellRect>([
      ["s:a", { x: 0, y: 0, width: 400, height: 300 }],
      ["s:b", { x: 0, y: 308, width: 400, height: 300 }],
      ["s:c", { x: 0, y: 616, width: 400, height: 0 }],
    ]);

    act(() => {
      root.render(
        <Harness
          deckRef={deckRef}
          activeKey="s:a"
          cellRects={collapsedRects}
          signal={signal}
          resetRowScales={resetRowScales}
        />,
      );
    });

    markSmoothReveal("s:c");
    act(() => {
      requestCellReveal("s:c");
    });
    expect(resetRowScales).toHaveBeenCalledTimes(1);
    expect(deck.scrollTop).toBe(0);

    const reopenedRects = new Map<string, GridCellRect>([
      ["s:a", { x: 0, y: 0, width: 400, height: 300 }],
      ["s:b", { x: 0, y: 308, width: 400, height: 300 }],
      ["s:c", { x: 0, y: 616, width: 400, height: 300 }],
    ]);
    act(() => {
      root.render(
        <Harness
          deckRef={deckRef}
          activeKey="s:c"
          cellRects={reopenedRects}
          signal={signal}
          resetRowScales={resetRowScales}
        />,
      );
    });

    expect(deck.scrollTop).toBe(316);
    expect(deck.scrollTo).toHaveBeenCalledWith({ top: 316, behavior: "smooth" });
  });
});
