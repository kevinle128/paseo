import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Text } from "react-native";
import Plus from "lucide-react-native/icons/plus";
import { page } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("React", React);

await page.viewport(1400, 800);
const { SidebarHeaderRow } = await import("./sidebar-header-row");
const { SidebarRailItemSlot } = await import("./sidebar-rail-context");
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const container = document.createElement("div");
document.body.appendChild(container);
const root = createRoot(container);

afterEach(() => {
  act(() => root.render(null));
});

describe("sidebar icon rail", () => {
  it("draws a row with an icon as a button under a rail test id, with the row label", () => {
    act(() =>
      root.render(
        <SidebarRailItemSlot>
          <SidebarHeaderRow icon={Plus} label="New workspace" onPress={vi.fn()} testID="row" />
        </SidebarRailItemSlot>,
      ),
    );
    const button = container.querySelector('[data-testid="sidebar-rail-row"]');
    expect(button?.getAttribute("aria-label")).toBe("New workspace");
    expect(container.querySelector('[data-testid="row"]')).toBeNull();
  });

  it("leaves out a row marked to stay out of the rail, and hides its item", () => {
    act(() =>
      root.render(
        <SidebarRailItemSlot>
          <SidebarHeaderRow
            icon={Plus}
            label="Legacy"
            onPress={vi.fn()}
            testID="legacy"
            omitInRail
          />
        </SidebarRailItemSlot>,
      ),
    );
    expect(container.querySelector('[data-testid="sidebar-rail-legacy"]')).toBeNull();
    expect(getComputedStyle(container.children[0] as Element).display).toBe("none");
  });

  it("hides an item whose rows have no icon", () => {
    act(() =>
      root.render(
        <>
          <SidebarRailItemSlot>
            <SidebarHeaderRow icon={null} label="No icon" onPress={vi.fn()} testID="plain" />
          </SidebarRailItemSlot>
          <SidebarRailItemSlot>
            <Text>Custom plugin content</Text>
          </SidebarRailItemSlot>
        </>,
      ),
    );
    expect(container.querySelector('[data-testid="sidebar-rail-plain"]')).toBeNull();
    const slots = Array.from(container.children);
    expect(slots.length).toBe(2);
    for (const slot of slots) {
      expect(getComputedStyle(slot).display).toBe("none");
    }
  });
});
