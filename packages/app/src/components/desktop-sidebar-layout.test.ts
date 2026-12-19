import { describe, expect, it } from "vitest";
import {
  resolveDesktopDivisionLayout,
  resolveWorkspaceActionPlacement,
  resolveWorkspaceBarActions,
  type WindowLayout,
} from "@/window-layout";
import {
  canDesktopAppSidebarShare,
  DESKTOP_CONTENT_CARD_HORIZONTAL_CHROME,
  resolveDesktopAppChromeLayout,
  resolveDesktopSidebarViewportWidth,
  resolveSidebarRailVisible,
  resolveDesktopAppContentMinimum,
  resolveDesktopSidebarInsetLeft,
  resolveDesktopSidebarInsetTop,
  resolveDesktopSidebarVisibility,
  resolveSidebarActivity,
  resolveDesktopSidebarWidth,
  resolveLeftSidebarPresentation,
} from "@/components/desktop-sidebar-layout";

describe("desktop sidebar layout", () => {
  const geometry: WindowLayout = {
    bounds: { x: 0, y: 0, width: 951, height: 669 },
    verticalBarEdge: "trailing",
    verticalBar: { x: 875, y: 160, width: 44, height: 450 },
    divisions: [{ x: 465, y: 0, width: 21, height: 669 }],
  };

  it("places workspace action symbols in the reported trailing bar", () => {
    expect(resolveWorkspaceActionPlacement(geometry)).toBe("vertical-bar");
    expect(resolveWorkspaceActionPlacement(null)).toBe("header");
    expect(resolveWorkspaceActionPlacement({ ...geometry, verticalBarEdge: "none" })).toBe(
      "header",
    );
    expect(resolveWorkspaceActionPlacement({ ...geometry, verticalBar: null })).toBe("header");
    expect(resolveWorkspaceActionPlacement({ ...geometry, verticalBarEdge: "leading" })).toBe(
      "header",
    );
  });

  it("shows the tab count only for the compact header selection", () => {
    expect(resolveWorkspaceBarActions("compact")).toEqual(["tab-count", "overflow", "explorer"]);
    expect(resolveWorkspaceBarActions("full")).toEqual(["overflow", "explorer"]);
  });

  it("allocates both panels around a live division without clamping to saved sidebar widths", () => {
    const input = {
      geometry,
      windowWidth: 951,
      windowHeight: 669,
      leftInset: 0,
      rightInset: 84,
    };
    expect(resolveDesktopDivisionLayout(input)).toEqual({
      sidebarWidth: 465,
      gap: 21,
      contentWidth: 381,
    });
    expect(
      resolveDesktopDivisionLayout({ ...input, geometry: { ...geometry, divisions: [] } }),
    ).toBeNull();
    expect(
      resolveDesktopDivisionLayout({ ...input, windowWidth: 669, windowHeight: 951 }),
    ).toBeNull();
    expect(resolveDesktopDivisionLayout({ ...input, geometry: null })).toBeNull();
    expect(
      resolveDesktopDivisionLayout({
        ...input,
        geometry: { ...geometry, divisions: [{ x: 0, y: 325, width: 951, height: 19 }] },
      }),
    ).toBeNull();
  });

  it("activates a revealed folded sidebar while preserving closed desktop intent", () => {
    expect(resolveSidebarActivity(true, false, false)).toBe(true);
    expect(resolveSidebarActivity(false, false, false)).toBe(false);
    expect(resolveSidebarActivity(true, true, false)).toBe(false);
    expect(resolveSidebarActivity(true, true, true)).toBe(true);
  });

  it("temporarily reveals navigation for a division without changing the saved closed intent", () => {
    const visibility = {
      chromeEnabled: true,
      isCompactLayout: false,
      isMounted: true,
      isOpen: false,
      canShare: false,
    };
    expect(
      resolveDesktopSidebarVisibility({
        ...visibility,
        divisionLayout: { sidebarWidth: 465, gap: 21, contentWidth: 381 },
      }),
    ).toBe(true);
    expect(resolveDesktopSidebarVisibility({ ...visibility, divisionLayout: null })).toBe(false);
    expect(visibility.isOpen).toBe(false);
  });

  it("keeps a retained sidebar hidden while app chrome is suppressed", () => {
    expect(
      resolveDesktopSidebarVisibility({
        chromeEnabled: false,
        isCompactLayout: false,
        isMounted: true,
        isOpen: true,
        canShare: true,
      }),
    ).toBe(false);
  });

  it("offers an overlay only after wide navigation yields its dock", () => {
    const input = {
      chromeEnabled: true,
      isCompactLayout: false,
      isFocusModeEnabled: false,
    };
    expect(resolveLeftSidebarPresentation({ ...input, desktopSidebarVisible: true })).toBe("dock");
    expect(resolveLeftSidebarPresentation({ ...input, desktopSidebarVisible: false })).toBe(
      "overlay",
    );
  });

  it("does not reveal navigation over a focused workspace or suppressed chrome", () => {
    const input = {
      chromeEnabled: true,
      isCompactLayout: false,
      isFocusModeEnabled: false,
      desktopSidebarVisible: false,
    };
    expect(resolveLeftSidebarPresentation({ ...input, isFocusModeEnabled: true })).toBe("hidden");
    expect(resolveLeftSidebarPresentation({ ...input, chromeEnabled: false })).toBe("hidden");
  });

  it("keeps phone navigation available independently of saved wide focus mode", () => {
    expect(
      resolveLeftSidebarPresentation({
        chromeEnabled: true,
        isCompactLayout: true,
        isFocusModeEnabled: true,
        desktopSidebarVisible: false,
      }),
    ).toBe("overlay");
  });

  it("gives the sidebar and content no window corner when the window header row is rendered", () => {
    for (const desktopSidebarRendered of [true, false]) {
      expect(
        resolveDesktopAppChromeLayout({
          windowHeaderRendered: true,
          desktopSidebarRendered,
          hasTopLeftWindowControls: true,
        }),
      ).toEqual({ sidebarCorners: "none", contentCorners: "none" });
    }
  });

  it("lets the docked sidebar own the top-left corner beside left window controls without the row", () => {
    expect(
      resolveDesktopAppChromeLayout({
        windowHeaderRendered: false,
        desktopSidebarRendered: true,
        hasTopLeftWindowControls: true,
      }),
    ).toEqual({ sidebarCorners: "top-left", contentCorners: "top-right" });
    expect(
      resolveDesktopAppChromeLayout({
        windowHeaderRendered: false,
        desktopSidebarRendered: true,
        hasTopLeftWindowControls: false,
      }),
    ).toEqual({ sidebarCorners: "none", contentCorners: "both" });
    expect(
      resolveDesktopAppChromeLayout({
        windowHeaderRendered: false,
        desktopSidebarRendered: false,
        hasTopLeftWindowControls: true,
      }),
    ).toEqual({ sidebarCorners: "none", contentCorners: "both" });
  });

  it("shows the icon rail only when the user closed the sidebar below a window header", () => {
    expect(resolveSidebarRailVisible({ windowHeaderRendered: true, isOpen: false })).toBe(true);
    expect(resolveSidebarRailVisible({ windowHeaderRendered: true, isOpen: true })).toBe(false);
    // Compact layouts and focus mode render no window header, so they get no rail.
    expect(resolveSidebarRailVisible({ windowHeaderRendered: false, isOpen: false })).toBe(false);
  });

  it("keeps the workspace card at its minimum beside a persisted wide sidebar", () => {
    const viewportWidth = resolveDesktopSidebarViewportWidth({
      windowWidth: 751,
      insetLeft: 0,
      insetRight: 0,
      windowHeaderRendered: true,
    });
    const sidebarWidth = resolveDesktopSidebarWidth({ requestedWidth: 600, viewportWidth });
    // 751 less the sidebar and the card's inset and borders still leaves the 400 minimum.
    expect(751 - sidebarWidth - DESKTOP_CONTENT_CARD_HORIZONTAL_CHROME).toBe(400);
  });

  it("uses the plain safe viewport without a content card", () => {
    expect(
      resolveDesktopSidebarViewportWidth({
        windowWidth: 751,
        insetLeft: 5,
        insetRight: 6,
        windowHeaderRendered: false,
      }),
    ).toBe(740);
  });

  it("clamps a persisted wide sidebar to preserve the center pane", () => {
    const atHalfScreen = resolveDesktopSidebarWidth({ requestedWidth: 600, viewportWidth: 751 });
    expect(atHalfScreen).toBe(351);
    expect(751 - atHalfScreen).toBe(400);

    const atBreakpoint = resolveDesktopSidebarWidth({ requestedWidth: 600, viewportWidth: 720 });
    expect(atBreakpoint).toBe(320);
    expect(720 - atBreakpoint).toBe(400);

    expect(resolveDesktopSidebarWidth({ requestedWidth: 600, viewportWidth: 1440 })).toBe(600);
  });

  it("yields app navigation when settings needs the shell width", () => {
    const settingsMinimum = resolveDesktopAppContentMinimum({ isSettingsRoute: true });
    expect(settingsMinimum).toBe(720);
    expect(
      canDesktopAppSidebarShare({
        contentMinimumWidth: settingsMinimum,
        requestedSidebarWidth: 320,
        viewportWidth: 751,
      }),
    ).toBe(false);
  });

  it("imposes no content minimum outside settings", () => {
    expect(resolveDesktopAppContentMinimum({ isSettingsRoute: false })).toBe(0);
    expect(
      canDesktopAppSidebarShare({
        contentMinimumWidth: resolveDesktopAppContentMinimum({ isSettingsRoute: false }),
        requestedSidebarWidth: 320,
        viewportWidth: 751,
      }),
    ).toBe(true);
  });
});

it("reserves room for Explorer and the workspace before showing app navigation", () => {
  const contentMinimumWidth = resolveDesktopAppContentMinimum({
    isSettingsRoute: false,
    explorerVisible: true,
  });
  expect(contentMinimumWidth).toBe(600);
  expect(
    canDesktopAppSidebarShare({
      contentMinimumWidth,
      requestedSidebarWidth: 320,
      viewportWidth: 744,
    }),
  ).toBe(false);
  expect(
    canDesktopAppSidebarShare({
      contentMinimumWidth,
      requestedSidebarWidth: 320,
      viewportWidth: 951,
    }),
  ).toBe(true);
});

it("insets an overlay sidebar's content by the left safe area and leaves the dock to app chrome", () => {
  expect(resolveDesktopSidebarInsetLeft({ overlay: true, safeAreaLeft: 20 })).toBe(20);
  expect(resolveDesktopSidebarInsetLeft({ overlay: false, safeAreaLeft: 20 })).toBe(0);
});

it("gives the overlay sidebar the window's top inset, which a wide layout surface spends", () => {
  // A wide web surface pads the status bar itself and leaves its content a top inset of 0.
  expect(
    resolveDesktopSidebarInsetTop({ overlay: true, safeAreaTop: 0, windowSafeAreaTop: 32 }),
  ).toBe(32);
  expect(
    resolveDesktopSidebarInsetTop({ overlay: false, safeAreaTop: 0, windowSafeAreaTop: 32 }),
  ).toBe(0);
});
