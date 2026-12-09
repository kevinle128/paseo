import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { page } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { WorkspaceGridCellProvider, type WorkspaceGridCell } from "./grid-cell-context";

vi.stubGlobal("React", React);

// The Unistyles test double picks breakpoint values when a stylesheet is created, so the
// header modules load only after the viewport is wide enough for the desktop layout.
await page.viewport(1400, 800);
const { GridCellMaximizeButton, WorkspaceHeaderSidebarToggle } = await import("./grid-cell-header");
const { useWorkspaceExplorerControls } =
  await import("@/screens/workspace/workspace-explorer-toggle");
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const chrome = vi.hoisted(() => ({ ownsObstruction: false }));

vi.mock("@/utils/desktop-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/desktop-window")>()),
  useHasOwnedWindowChromeObstruction: () => chrome.ownsObstruction,
  useOwnsWindowChromeCorner: () => chrome.ownsObstruction,
  useHasWindowChromeObstruction: () => chrome.ownsObstruction,
}));

const container = document.createElement("div");
document.body.appendChild(container);
const root = createRoot(container);

afterEach(() => {
  act(() => root.render(null));
  chrome.ownsObstruction = false;
});

const cell: WorkspaceGridCell = {
  isFocused: true,
  isMaximized: false,
  toggleMaximize: vi.fn(),
  focusCell: vi.fn(),
  pointerFocusClaim: {} as WorkspaceGridCell["pointerFocusClaim"],
};

const ACTIONS_ROW_STYLE = { display: "flex", justifyContent: "flex-end", width: 400 } as const;

function Actions() {
  const explorer = useWorkspaceExplorerControls({
    hasWorkspace: true,
    compact: false,
    focusMode: false,
    expanded: false,
    onToggle: vi.fn(),
  });
  return (
    <div style={ACTIONS_ROW_STYLE}>
      <GridCellMaximizeButton />
      {explorer.headerAction}
    </div>
  );
}

function renderInCell(children: React.ReactNode) {
  act(() =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <CoreRegistriesProvider>
          <WorkspaceGridCellProvider value={cell}>{children}</WorkspaceGridCellProvider>
        </CoreRegistriesProvider>
      </I18nextProvider>,
    ),
  );
}

describe("grid cell header", () => {
  it("puts the maximize button left of the Explorer toggle, which stays the last control", () => {
    renderInCell(<Actions />);
    const explorer = container.querySelector('[data-testid="workspace-explorer-toggle"]')!;
    const maximize = container.querySelector('[data-testid="workspace-grid-cell-maximize"]')!;
    const a = explorer.getBoundingClientRect();
    const b = maximize.getBoundingClientRect();
    expect(a.width).toBeGreaterThan(0);
    expect(b.width).toBeGreaterThan(0);
    expect(b.right).toBeLessThanOrEqual(a.left);
    expect(a.right).toBeGreaterThanOrEqual(b.right);
  });

  it("keeps the sidebar slot only in the cell that owns the window controls", () => {
    chrome.ownsObstruction = true;
    renderInCell(<WorkspaceHeaderSidebarToggle />);
    expect(container.childElementCount).toBe(1);
    expect(container.querySelector("button")).toBeNull();

    chrome.ownsObstruction = false;
    renderInCell(<WorkspaceHeaderSidebarToggle />);
    expect(container.childElementCount).toBe(0);
  });
});
