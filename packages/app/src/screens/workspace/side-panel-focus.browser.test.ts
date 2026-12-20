import { afterEach, expect, it } from "vitest";
import { forgetSidePanelFocus, isSidePanelCurrent } from "@/screens/workspace/side-panel-focus";

afterEach(() => {
  forgetSidePanelFocus();
  document.body.replaceChildren();
});

function focusInside(testId: string): HTMLElement {
  const panel = document.createElement("div");
  panel.dataset.testid = testId;
  const input = document.createElement("input");
  panel.append(input);
  document.body.append(panel);
  input.focus();
  return input;
}

it("remembers that the Side panel held focus when focus then leaves both panels", () => {
  const input = focusInside("workspace-explorer-sidebar");
  expect(isSidePanelCurrent()).toBe(true);

  input.blur();
  expect(isSidePanelCurrent()).toBe(true);
});

it("forgets the Side panel once it is hidden", () => {
  const input = focusInside("workspace-explorer-sidebar");
  input.blur();

  forgetSidePanelFocus();

  expect(isSidePanelCurrent()).toBe(false);
});
