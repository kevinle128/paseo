import { describe, expect, it } from "vitest";
import { resolveDockHeaderAction, resolveSidePanelChromeCorners } from "./narrow-row";

describe("resolveDockHeaderAction", () => {
  const dockAction = "dock";
  const narrowAction = "toggle";

  it("keeps the dock action while the panel is docked", () => {
    expect(resolveDockHeaderAction({ narrow: false, dockAction, narrowAction })).toBe(dockAction);
  });

  it("shows the toggle in the header while the panel covers a narrow row", () => {
    expect(resolveDockHeaderAction({ narrow: true, dockAction, narrowAction })).toBe(narrowAction);
  });

  it("keeps the dock action when the titlebar already holds the toggle", () => {
    expect(resolveDockHeaderAction({ narrow: true, dockAction })).toBe(dockAction);
  });
});

describe("resolveSidePanelChromeCorners", () => {
  it("takes only the top-right corner while docked", () => {
    expect(resolveSidePanelChromeCorners(false)).toBe("top-right");
  });

  it("takes every corner the row owns while it covers a narrow row", () => {
    expect(resolveSidePanelChromeCorners(true)).toBe("both");
  });
});
