import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Text } from "react-native";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { MenuItem, MenuRoot, MenuSurface, MenuTrigger } from "./index";

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(() => vi.stubGlobal("React", React));

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function mount(node: ReactNode): void {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const mountedRoot = root;
  act(() => mountedRoot.render(<CoreRegistriesProvider>{node}</CoreRegistriesProvider>));
}

afterEach(() => {
  const mountedRoot = root;
  if (mountedRoot) act(() => mountedRoot.unmount());
  container?.remove();
  root = null;
  container = null;
});

it("shows the tooltip of a disabled row on hover without selecting it", async () => {
  await page.viewport(1280, 900);
  const onSelect = vi.fn();
  mount(
    <MenuRoot>
      <MenuTrigger testID="trigger" accessibilityLabel="Open menu">
        <Text>Open menu</Text>
      </MenuTrigger>
      <MenuSurface testID="panel">
        <MenuItem testID="linked-row" disabled tooltip="This pane is linked" onSelect={onSelect}>
          Link task
        </MenuItem>
      </MenuSurface>
    </MenuRoot>,
  );
  const trigger = document.querySelector('[data-testid="trigger"]');
  if (!(trigger instanceof HTMLElement)) throw new Error("trigger did not render");
  act(() => trigger.click());

  // The row itself takes no pointer events while disabled; the user's pointer lands on its wrapper.
  const rowElement = document.querySelector('[data-testid="linked-row"]');
  if (!(rowElement instanceof HTMLElement)) throw new Error("the disabled row did not render");
  const wrapper = rowElement.parentElement;
  if (!wrapper) throw new Error("the disabled row has no wrapper");
  await userEvent.hover(page.elementLocator(wrapper));

  await expect.element(page.getByRole("tooltip")).toHaveTextContent("This pane is linked");
  act(() => rowElement.click());
  expect(onSelect).not.toHaveBeenCalled();
});
