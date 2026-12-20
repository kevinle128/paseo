import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { View } from "react-native";
import { page } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("React", React);

await page.viewport(1400, 800);
const { SidebarRailFrame } = await import("./sidebar-rail-frame");
const { ScreenHeader } = await import("@/components/headers/screen-header");
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ROW = { flexDirection: "row", height: 300 } as const;
const FILL = { flex: 1 } as const;

const container = document.createElement("div");
document.body.appendChild(container);
const root = createRoot(container);

afterEach(() => {
  act(() => root.render(null));
});

function byTestId(testID: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
  if (!element) throw new Error(`missing ${testID}`);
  return element;
}

describe("sidebar rail corner chrome", () => {
  function renderRailBesideHeader() {
    act(() =>
      root.render(
        <View style={ROW}>
          <SidebarRailFrame showToggle={false}>
            <View />
          </SidebarRailFrame>
          <View style={FILL}>
            <ScreenHeader left={null} right={null} />
          </View>
        </View>,
      ),
    );
  }

  it("draws the rail band like the workspace header and runs the header border across it", () => {
    renderRailBesideHeader();
    const band = getComputedStyle(byTestId("sidebar-rail-band"));
    const header = byTestId("composer-dock-header");
    const headerStyle = getComputedStyle(header);
    expect(band.backgroundColor).toBe(headerStyle.backgroundColor);

    const bandBox = byTestId("sidebar-rail-band").getBoundingClientRect();
    const headerBox = header.getBoundingClientRect();
    expect(bandBox.top).toBe(headerBox.top);
    expect(bandBox.bottom).toBe(headerBox.bottom);
    expect(band.borderBottomWidth).toBe("1px");
    // The header's border is on its row: same width and color, ending on the same line as the band.
    const headerRow = [...header.querySelectorAll<HTMLElement>("*")].find(
      (node) => getComputedStyle(node).borderBottomWidth === "1px",
    );
    expect(headerRow).toBeDefined();
    expect(getComputedStyle(headerRow as HTMLElement).borderBottomColor).toBe(
      band.borderBottomColor,
    );
    expect((headerRow as HTMLElement).getBoundingClientRect().bottom).toBe(bandBox.bottom);
  });

  it("starts the rail's one right border at the band's bottom border", () => {
    renderRailBesideHeader();
    const band = byTestId("sidebar-rail-band").getBoundingClientRect();
    const bodyElement = byTestId("sidebar-rail-body");
    const body = bodyElement.getBoundingClientRect();
    const bodyStyle = getComputedStyle(bodyElement);
    expect(bodyStyle.borderRightWidth).toBe("1px");
    expect(body.top).toBe(band.bottom);
    expect(getComputedStyle(byTestId("sidebar-rail")).borderRightWidth).toBe("0px");
    expect(getComputedStyle(byTestId("sidebar-rail-band")).borderRightWidth).toBe("0px");
  });
});
