import { describe, expect, it } from "vitest";
import { DESKTOP_WINDOW_HEADER_HEIGHT } from "@/constants/layout";
import {
  getDesktopWindowControlsPresentation,
  resolveDesktopWindowHeaderHeight,
} from "@/desktop/window-chrome-presentation";

describe("resolveDesktopWindowHeaderHeight", () => {
  it("keeps the traffic-light-centered height without custom controls", () => {
    expect(resolveDesktopWindowHeaderHeight(null)).toBe(DESKTOP_WINDOW_HEADER_HEIGHT);
  });

  it.each(["custom-windows", "custom-linux"] as const)(
    "contains the %s caption controls",
    (mode) => {
      const presentation = getDesktopWindowControlsPresentation(mode);
      const height = resolveDesktopWindowHeaderHeight(mode);
      expect(height).toBeGreaterThanOrEqual(presentation.railHeight);
      expect(height).toBeGreaterThanOrEqual(presentation.controlHeight);
      expect(height).toBeGreaterThanOrEqual(DESKTOP_WINDOW_HEADER_HEIGHT);
    },
  );
});
