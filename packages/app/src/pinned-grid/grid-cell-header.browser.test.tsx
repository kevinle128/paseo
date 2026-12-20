import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { page } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { WorkspaceGridCellProvider, type WorkspaceGridCell } from "./grid-cell-context";

vi.stubGlobal("React", React);

// The Unistyles test double picks breakpoint values when a stylesheet is created, so the
// header modules load only after the viewport is wide enough for the desktop layout.
await page.viewport(1400, 800);
const { SidebarRailVisibleProvider } = await import("@/utils/desktop-window");
const { GridCellTrailingActions, WorkspaceHeaderSidebarToggle } =
  await import("./grid-cell-header");
const { useWorkspaceExplorerControls } =
  await import("@/screens/workspace/workspace-explorer-toggle");
const { CompactHeader } = await import("@/components/headers/compact-header");
const { CompactWorkspaceHeader } = await import("@/screens/workspace/compact-workspace-header");
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// `ownsObstruction`: the cell sits under left window controls (macOS windowed). `ownsCorner`
// overrides who owns the top-left corner when it differs (web, Windows, Linux, fullscreen).
const chrome = vi.hoisted(() => ({ ownsObstruction: false, ownsCorner: null as boolean | null }));

vi.mock("@/utils/desktop-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/desktop-window")>()),
  useHasOwnedWindowChromeObstruction: () => chrome.ownsObstruction,
  useOwnsWindowChromeCorner: () => chrome.ownsCorner ?? chrome.ownsObstruction,
  useHasWindowChromeObstruction: () => chrome.ownsObstruction,
}));

const queryClient = new QueryClient();

const container = document.createElement("div");
document.body.appendChild(container);
const root = createRoot(container);

afterEach(() => {
  act(() => root.render(null));
  chrome.ownsObstruction = false;
  chrome.ownsCorner = null;
});

const cell: WorkspaceGridCell = {
  isFocused: true,
  isMaximized: false,
  toggleMaximize: vi.fn(),
  focusCell: vi.fn(),
  pointerFocusClaim: {} as WorkspaceGridCell["pointerFocusClaim"],
};

const ACTIONS_ROW_STYLE = { display: "flex", justifyContent: "flex-end", width: 400 } as const;

function Actions({ withExplorer }: { withExplorer: boolean }) {
  const explorer = useWorkspaceExplorerControls({
    hasWorkspace: true,
    compact: false,
    focusMode: false,
    expanded: false,
    onToggle: vi.fn(),
    menu: null,
  });
  return (
    <div style={ACTIONS_ROW_STYLE}>
      <GridCellTrailingActions explorerAction={withExplorer ? explorer.headerAction : null} />
    </div>
  );
}

function renderInCell(children: React.ReactNode) {
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <CoreRegistriesProvider>
            <PortalProvider>
              <WorkspaceGridCellProvider value={cell}>{children}</WorkspaceGridCellProvider>
            </PortalProvider>
          </CoreRegistriesProvider>
        </I18nextProvider>
      </QueryClientProvider>,
    ),
  );
}

function marginRight(element: Element): number {
  return parseFloat(getComputedStyle(element).marginRight);
}

function precedes(a: Element, b: Element): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

const tabSwitcher = <button type="button" data-testid="tabs" />;
const explorerAction = <button type="button" data-testid="explorer" />;

describe("grid cell header", () => {
  it("puts the maximize button left of the Explorer toggle, which stays the last control", () => {
    renderInCell(<Actions withExplorer />);
    const explorer = container.querySelector('[data-testid="workspace-explorer-toggle"]')!;
    const maximize = container.querySelector('[data-testid="workspace-grid-cell-maximize"]')!;
    const a = explorer.getBoundingClientRect();
    const b = maximize.getBoundingClientRect();
    expect(a.width).toBeGreaterThan(0);
    expect(b.width).toBeGreaterThan(0);
    expect(b.right).toBeLessThanOrEqual(a.left);
    expect(a.right).toBeGreaterThanOrEqual(b.right);
    expect(marginRight(maximize)).toBe(0);
  });

  it("aligns the maximize button to the edge when no Explorer control follows it", () => {
    renderInCell(<Actions withExplorer={false} />);
    const maximize = container.querySelector('[data-testid="workspace-grid-cell-maximize"]')!;
    expect(container.querySelector('[data-testid="workspace-explorer-toggle"]')).toBeNull();
    expect(marginRight(maximize)).toBeLessThan(0);
  });

  it("shows the real sidebar toggle in the cell that owns the top-left corner without window controls", () => {
    chrome.ownsCorner = true;
    renderInCell(<WorkspaceHeaderSidebarToggle />);
    expect(container.querySelector("button")).not.toBeNull();

    chrome.ownsCorner = false;
    renderInCell(<WorkspaceHeaderSidebarToggle />);
    expect(container.childElementCount).toBe(0);
  });

  it("shows the real toggle in the compact header of the owning cell without window controls", () => {
    // A fresh element each render: the chrome mock is not context, so React would skip a reused one.
    const header = () => <CompactHeader navigation="menu" title="Workspace" titleTestID="title" />;
    chrome.ownsCorner = true;
    renderInCell(header());
    expect(container.querySelector('[data-testid="menu-button"]')).not.toBeNull();

    chrome.ownsCorner = false;
    renderInCell(header());
    expect(container.querySelector('[data-testid="menu-button"]')).toBeNull();
  });

  it("leaves the sidebar toggle to the rail band on web while the rail shows", () => {
    chrome.ownsCorner = true;
    const header = () => (
      <SidebarRailVisibleProvider value>
        <WorkspaceHeaderSidebarToggle />
        <CompactHeader navigation="menu" title="Workspace" titleTestID="title" />
      </SidebarRailVisibleProvider>
    );
    renderInCell(header());
    expect(container.querySelector('[data-testid="menu-button"]')).toBeNull();
  });

  it("keeps an empty slot beside left window controls while the rail shows", () => {
    chrome.ownsObstruction = true;
    renderInCell(
      <SidebarRailVisibleProvider value>
        <WorkspaceHeaderSidebarToggle />
      </SidebarRailVisibleProvider>,
    );
    expect(container.childElementCount).toBe(1);
    expect(container.querySelector("button")).toBeNull();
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

  it("starts the compact header title after the sidebar slot in the owning cell", () => {
    // A fresh element each render: the chrome mock is not context, so React would skip a reused one.
    const header = () => <CompactHeader navigation="menu" title="Workspace" titleTestID="title" />;
    renderInCell(header());
    const withoutSlot = container.querySelector('[data-testid="title"]')!.getBoundingClientRect();

    chrome.ownsObstruction = true;
    renderInCell(header());
    const withSlot = container.querySelector('[data-testid="title"]')!.getBoundingClientRect();
    expect(container.querySelector("button")).toBeNull();
    expect(withSlot.left).toBeGreaterThan(withoutSlot.left);
  });

  it("puts the compact header's maximize button between the overflow menu and the Explorer", () => {
    renderInCell(
      <CompactWorkspaceHeader
        isRouteFocused
        isCompact={false}
        serverId="test"
        isLoading={false}
        title="Workspace"
        subtitle="Project"
        explorerAction={explorerAction}
        inDesktopTitlebar={false}
        tabSwitcher={tabSwitcher}
        headerVariant="compact"
      >
        <button type="button" data-testid="overflow" />
      </CompactWorkspaceHeader>,
    );
    const maximize = container.querySelector('[data-testid="workspace-grid-cell-maximize"]')!;
    const tabs = container.querySelector('[data-testid="tabs"]')!;
    const overflow = container.querySelector('[data-testid="overflow"]')!;
    const explorer = container.querySelector('[data-testid="explorer"]')!;
    expect(precedes(tabs, maximize)).toBe(true);
    expect(precedes(overflow, maximize)).toBe(true);
    expect(precedes(maximize, explorer)).toBe(true);
  });
});
