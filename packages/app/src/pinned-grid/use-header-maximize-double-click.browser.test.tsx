import React, { useRef } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { View } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceGridCellProvider, type WorkspaceGridCell } from "./grid-cell-context";
import { useHeaderMaximizeDoubleClick } from "./use-header-maximize-double-click";

const TAB_SELECTOR = '[data-testid^="tab-"]';

function Header({ allowSelector }: { allowSelector?: string }) {
  const ref = useRef<View | null>(null);
  useHeaderMaximizeDoubleClick(ref, allowSelector);
  return (
    <div ref={ref as unknown as React.Ref<HTMLDivElement>} data-testid="header">
      <span data-testid="empty">empty</span>
      <div role="button" data-testid="tab-a">
        <span data-testid="tab-a-label">Tab</span>
        <button type="button" data-testid="close">
          x
        </button>
      </div>
    </div>
  );
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  root?.unmount();
  host?.remove();
  root = null;
  host = null;
});

function mount(cell: WorkspaceGridCell | null, allowSelector?: string) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  flushSync(() => {
    root!.render(
      <WorkspaceGridCellProvider value={cell}>
        <Header allowSelector={allowSelector} />
      </WorkspaceGridCellProvider>,
    );
  });
}

function dblclick(testId: string) {
  host!
    .querySelector(`[data-testid="${testId}"]`)!
    .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
}

function gridCell(toggleMaximize: () => void): WorkspaceGridCell {
  return {
    isFocused: true,
    isMaximized: false,
    toggleMaximize,
    focusCell: vi.fn(),
    pointerFocusClaim: {} as WorkspaceGridCell["pointerFocusClaim"],
  };
}

describe("useHeaderMaximizeDoubleClick", () => {
  it("toggles maximize on empty space and on an allowed tab, never on a nested control", () => {
    const toggle = vi.fn();
    mount(gridCell(toggle), TAB_SELECTOR);
    dblclick("empty");
    dblclick("tab-a-label");
    expect(toggle).toHaveBeenCalledTimes(2);
    dblclick("close");
    expect(toggle).toHaveBeenCalledTimes(2);
  });

  it("skips every interactive element when no selector is allowed", () => {
    const toggle = vi.fn();
    mount(gridCell(toggle));
    dblclick("tab-a-label");
    expect(toggle).not.toHaveBeenCalled();
    dblclick("empty");
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it("does nothing outside a grid cell", () => {
    mount(null, TAB_SELECTOR);
    expect(() => dblclick("tab-a-label")).not.toThrow();
  });
});
