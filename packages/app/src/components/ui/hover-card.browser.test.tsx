import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PortalProvider } from "@gorhom/portal";
import { View } from "react-native";
import { page } from "vitest/browser";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computePosition, type Alignment, type Placement } from "./anchor";
import { createGridScrollSignal, GridScrollSignalProvider } from "@/pinned-grid/grid-scroll-signal";
import { WorkspaceGridCellProvider, type WorkspaceGridCell } from "@/pinned-grid/grid-cell-context";

// App sources compile against the classic JSX runtime, which expects React on the global.
vi.stubGlobal("React", React);
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// The Unistyles test double picks breakpoint values when a stylesheet is created, so the
// modules load only after the viewport has its final size.
const WINDOW = { width: 1000, height: 800 };
await page.viewport(WINDOW.width, WINDOW.height);
const { HoverCard, HoverCardContent, HoverCardTrigger } = await import("./hover-card");
const { FloatingPanelPortalHost, FloatingPanelPortalHostNameProvider } =
  await import("./floating-panel-portal");

const HOST_NAME = "hover-card-test-host";
const BOX = { left: 300, top: 200, width: 260, height: 300 };
const TRIGGER_SIZE = 20;
const CARD_PADDING = 8;

const cell: WorkspaceGridCell = {
  isFocused: true,
  isMaximized: false,
  toggleMaximize: () => {},
  focusCell: () => {},
  pointerFocusClaim: {} as WorkspaceGridCell["pointerFocusClaim"],
};

interface Scenario {
  /** Renders inside a pinned-grid cell. */
  inGrid: boolean;
  /** Trigger position inside the box. */
  trigger: { left: number; top: number };
  placement: Placement;
  alignment?: Alignment;
  contentWidth?: number;
  contentHeight: number;
  /** Extra surface style, as a caller passes to the card. */
  surfaceStyle?: { gap?: number; minWidth?: number };
  /** Sections laid out one under another inside the card. */
  sectionCount?: number;
  /** Height of the scrolling grid viewport that shows the top of the box, or the whole box. */
  gridViewportHeight?: number;
}

interface Rects {
  box: DOMRect;
  viewport: DOMRect;
  card: DOMRect;
  trigger: DOMRect;
  scrollable: HTMLElement | null;
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const TRIGGER_STYLE = { width: TRIGGER_SIZE, height: TRIGGER_SIZE };
const BOX_STYLE = {
  position: "relative",
  overflow: "hidden",
  width: BOX.width,
  height: BOX.height,
} as const;

function CardAndTrigger({ scenario }: { scenario: Scenario }): ReactNode {
  const { trigger, placement, alignment, contentWidth, contentHeight, surfaceStyle } = scenario;
  const sectionCount = scenario.sectionCount ?? 1;
  const anchorStyle = React.useMemo(
    () => ({
      position: "absolute" as const,
      left: trigger.left,
      top: trigger.top,
      width: TRIGGER_SIZE,
      height: TRIGGER_SIZE,
    }),
    [trigger.left, trigger.top],
  );
  const cardStyle = React.useMemo(
    () => ({ ...(contentWidth ? { width: contentWidth } : {}), ...surfaceStyle }),
    [contentWidth, surfaceStyle],
  );
  const contentStyle = React.useMemo(
    () => ({ height: contentHeight, minWidth: 40 }),
    [contentHeight],
  );
  return (
    <HoverCard>
      <div style={anchorStyle}>
        <HoverCardTrigger>
          <View testID="trigger" style={TRIGGER_STYLE} />
        </HoverCardTrigger>
      </div>
      <FloatingPanelPortalHostNameProvider hostName={HOST_NAME}>
        <HoverCardContent
          placement={placement}
          alignment={alignment}
          offset={8}
          testID="card"
          style={cardStyle}
        >
          {Array.from({ length: sectionCount }, (_, index) => (
            <View key={index} testID={`card-section-${index}`} style={contentStyle} />
          ))}
        </HoverCardContent>
      </FloatingPanelPortalHostNameProvider>
    </HoverCard>
  );
}

function Box({ scenario }: { scenario: Scenario }): ReactNode {
  return (
    <div data-testid="box" style={BOX_STYLE}>
      <CoreRegistriesProvider>
        <PortalProvider>
          <CardAndTrigger scenario={scenario} />
          <FloatingPanelPortalHost name={HOST_NAME} />
        </PortalProvider>
      </CoreRegistriesProvider>
    </div>
  );
}

function Cell({ scenario }: { scenario: Scenario }): ReactNode {
  const signal = React.useMemo(() => createGridScrollSignal(), []);
  const viewportRef = React.useCallback(
    (element: HTMLDivElement | null) => signal.setViewport(element),
    [signal],
  );
  const viewportStyle = React.useMemo(
    () => ({
      position: "absolute" as const,
      left: BOX.left,
      top: BOX.top,
      width: BOX.width,
      height: scenario.gridViewportHeight ?? BOX.height,
      overflowY: "auto" as const,
    }),
    [scenario.gridViewportHeight],
  );
  const box = <Box scenario={scenario} />;
  return (
    <div data-testid="grid-viewport" ref={viewportRef} style={viewportStyle}>
      <GridScrollSignalProvider signal={signal}>
        {scenario.inGrid ? (
          <WorkspaceGridCellProvider value={cell}>{box}</WorkspaceGridCellProvider>
        ) : (
          box
        )}
      </GridScrollSignalProvider>
    </div>
  );
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function findScrollable(card: HTMLElement): HTMLElement | null {
  const candidates = [card, ...card.querySelectorAll<HTMLElement>("div")];
  return (
    candidates.find((element) => {
      const { overflowY } = getComputedStyle(element);
      return (overflowY === "auto" || overflowY === "scroll") && element.scrollHeight > 0;
    }) ?? null
  );
}

/** Opens the card with a real pointer hover and returns its rects once placement stops moving. */
async function openCard(scenario: Scenario): Promise<Rects> {
  act(() => root.render(<Cell scenario={scenario} />));
  // A card as tall as the cell opens over its own trigger, so the pointer is already on the card
  // when the hover action checks what receives it.
  await page.getByTestId("trigger").hover({ force: true });
  await expect.element(page.getByTestId("card")).toBeVisible();
  const card = page.getByTestId("card").element() as HTMLElement;
  let previous = "";
  for (let frame = 0; frame < 120; frame++) {
    await nextFrame();
    const { left, top, width, height } = card.getBoundingClientRect();
    const current = [left, top, width, height].join(",");
    if (current === previous) break;
    previous = current;
  }
  return {
    box: page.getByTestId("box").element().getBoundingClientRect(),
    viewport: page.getByTestId("grid-viewport").element().getBoundingClientRect(),
    card: card.getBoundingClientRect(),
    trigger: page.getByTestId("trigger").element().getBoundingClientRect(),
    scrollable: findScrollable(card),
  };
}

function expectInside(
  inner: DOMRect,
  outer: { left: number; top: number; right: number; bottom: number },
) {
  expect(inner.left).toBeGreaterThanOrEqual(outer.left - 0.5);
  expect(inner.top).toBeGreaterThanOrEqual(outer.top - 0.5);
  expect(inner.right).toBeLessThanOrEqual(outer.right + 0.5);
  expect(inner.bottom).toBeLessThanOrEqual(outer.bottom + 0.5);
}

describe("hover card in a pinned-grid cell", () => {
  it("shifts a card centered on a trigger at the cell's right edge back inside the cell", async () => {
    const { box, card } = await openCard({
      inGrid: true,
      trigger: { left: BOX.width - TRIGGER_SIZE, top: 150 },
      placement: "top",
      contentWidth: 200,
      contentHeight: 100,
    });
    expectInside(card, box);
  });

  it("flips to the side of the trigger that has room inside the cell, not inside the window", async () => {
    const { box, card, trigger } = await openCard({
      inGrid: true,
      trigger: { left: 120, top: 40 },
      placement: "top",
      contentWidth: 200,
      contentHeight: 120,
    });
    expectInside(card, box);
    expect(card.top).toBeGreaterThanOrEqual(trigger.bottom);
  });

  it("keeps a card with a fixed width wider than the cell inside the cell", async () => {
    const { box, card } = await openCard({
      inGrid: true,
      trigger: { left: 120, top: 150 },
      placement: "top",
      contentWidth: 300,
      contentHeight: 100,
    });
    expectInside(card, box);
    expect(card.width).toBeLessThanOrEqual(BOX.width - CARD_PADDING * 2);
  });

  it("caps a card taller than the cell to the cell and scrolls its content inside", async () => {
    const { box, card, scrollable } = await openCard({
      inGrid: true,
      trigger: { left: 120, top: 150 },
      placement: "top",
      contentWidth: 200,
      contentHeight: 600,
    });
    expectInside(card, box);
    expect(card.height).toBeLessThanOrEqual(BOX.height - CARD_PADDING * 2);
    if (!scrollable) throw new Error("The card content must sit in a scroll view.");
    expect(scrollable.scrollHeight).toBeGreaterThanOrEqual(600);
    expect(scrollable.clientHeight).toBeLessThan(600);
  });

  it("stays inside the part of a cell that the grid viewport shows", async () => {
    const { box, viewport, card } = await openCard({
      inGrid: true,
      trigger: { left: 120, top: 100 },
      placement: "bottom",
      contentWidth: 200,
      contentHeight: 100,
      gridViewportHeight: 180,
    });
    expect(viewport.height).toBeLessThan(box.height);
    expectInside(card, {
      left: Math.max(box.left, viewport.left),
      top: Math.max(box.top, viewport.top),
      right: Math.min(box.right, viewport.right),
      bottom: Math.min(box.bottom, viewport.bottom),
    });
  });
});

describe("hover card sections in a pinned-grid cell", () => {
  it("keeps the gap the surface style puts between sections", async () => {
    await openCard({
      inGrid: true,
      trigger: { left: 120, top: 150 },
      placement: "top",
      contentWidth: 200,
      contentHeight: 40,
      sectionCount: 2,
      surfaceStyle: { gap: 12 },
    });
    const first = page.getByTestId("card-section-0").element().getBoundingClientRect();
    const second = page.getByTestId("card-section-1").element().getBoundingClientRect();
    expect(second.top - first.bottom).toBe(12);
  });

  it("keeps a card whose style sets a minimum width wider than the cell inside the cell", async () => {
    const { box, card } = await openCard({
      inGrid: true,
      trigger: { left: 120, top: 150 },
      placement: "top",
      contentHeight: 100,
      surfaceStyle: { minWidth: 300 },
    });
    expectInside(card, box);
    expect(card.width).toBeLessThanOrEqual(BOX.width - CARD_PADDING * 2);
  });
});

describe("hover card outside a pinned grid", () => {
  it("is placed against the window, not against its portal host", async () => {
    const scenario: Scenario = {
      inGrid: false,
      trigger: { left: BOX.width - TRIGGER_SIZE, top: 150 },
      placement: "top",
      contentWidth: 200,
      contentHeight: 100,
    };
    const { box, card, trigger } = await openCard(scenario);
    const expected = computePosition({
      triggerRect: { x: trigger.x, y: trigger.y, width: trigger.width, height: trigger.height },
      contentSize: { width: card.width, height: card.height },
      displayArea: { x: 0, y: 0, ...WINDOW },
      placement: "top",
      alignment: "center",
      offset: 8,
      flipHorizontal: true,
    });
    expect(card.right).toBeGreaterThan(box.right);
    expect(card.left).toBeCloseTo(expected.x, 0);
    expect(card.top).toBeCloseTo(expected.y, 0);
  });
});
