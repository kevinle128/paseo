// Ported from t3code (MIT), apps/web/src/components/files/office/sheet-resize.browser.test.ts @ 5769aab5. See ../LICENSE.t3code
/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- the test host renders the case with its own handlers */
import JSZip from "jszip";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { Spreadsheet } from "./spreadsheet.web";

const RELATIONSHIPS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const VIEW = { digitWidth: 7, themeFonts: { major: "Calibri Light", minor: "Calibri" } };

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  // The grid is 500 pixels wide, and a click outside the viewport misses it.
  await page.viewport(800, 600);
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  // A pane has a definite size; the grid fills it and scrolls inside it.
  Object.assign(container.style, { display: "flex", width: "500px", height: "300px" });
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

// A1 holds no text: a frame with text waits on fetching its font, which can outlast the wait below.
async function linkedWorkbook(): Promise<ArrayBuffer> {
  const archive = new JSZip();
  archive.file(
    "xl/workbook.xml",
    `<workbook xmlns:r="${RELATIONSHIPS}"><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  archive.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships><Relationship Id="rId1" Type="${RELATIONSHIPS}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
  );
  archive.file(
    "xl/worksheets/sheet1.xml",
    `<worksheet xmlns:r="${RELATIONSHIPS}"><sheetData><row r="1"><c r="A1"/></row></sheetData><hyperlinks><hyperlink ref="A1:Z60" r:id="rId1"/></hyperlinks></worksheet>`,
  );
  archive.file(
    "xl/worksheets/_rels/sheet1.xml.rels",
    `<Relationships><Relationship Id="rId1" Type="${RELATIONSHIPS}/hyperlink" Target="https://example.com" TargetMode="External"/></Relationships>`,
  );
  return archive.generateAsync({ type: "arraybuffer" });
}

test("only a plain click inside the cells follows a hyperlink", async () => {
  const opened: string[] = [];
  const errors: unknown[] = [];
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <Spreadsheet
          bytes={await linkedWorkbook()}
          view={VIEW}
          attempt={0}
          onDetails={() => {}}
          onError={(cause) => errors.push(cause)}
          openUrl={(url) => {
            opened.push(url);
          }}
        />
      </I18nextProvider>,
    ),
  );
  await vi.waitFor(() => expect(container.querySelector('[role="grid"]')).not.toBeNull(), {
    timeout: 30_000,
  });
  const grid = container.querySelector<HTMLElement>('[role="grid"]');
  const canvas = grid?.querySelector("canvas");
  if (!grid || !canvas) throw new Error("The grid is not rendered");
  expect(grid.getAttribute("aria-label")).toBe("Summary");

  const context = canvas.getContext("2d");
  if (!context) throw new Error("The grid canvas has no 2d context");
  // The row header band is painted grey, so a painted frame leaves its pixels between white and black.
  await vi.waitFor(
    () => {
      const red = context.getImageData(10, 10, 1, 1).data[0] ?? 0;
      expect(red).toBeGreaterThan(0);
      expect(red).toBeLessThan(255);
    },
    { timeout: 30_000 },
  );

  // Positions are relative to the grid, whose canvas sits at its top-left corner.
  const inset = {
    x: canvas.getBoundingClientRect().left - grid.getBoundingClientRect().left,
    y: canvas.getBoundingClientRect().top - grid.getBoundingClientRect().top,
  };

  // A Shift click selects a range and follows no link.
  await userEvent.keyboard("{Shift>}");
  await userEvent.click(grid, { position: { x: inset.x + 76, y: inset.y + 30 } });
  await userEvent.keyboard("{/Shift}");
  expect(opened).toEqual([]);

  // The edge cell, so the scrollbar press beside it clamps to the same cell.
  await userEvent.click(grid, { position: { x: inset.x + grid.clientWidth - 5, y: inset.y + 30 } });
  await vi.waitFor(() => expect(opened).toEqual(["https://example.com/"]));

  // Presses just past the cell area, where native scrollbars sit, beside edge cells. A real press
  // there belongs to the browser, so these are dispatched on the grid itself.
  const rect = canvas.getBoundingClientRect();
  const press = (clientX: number, clientY: number) =>
    act(() => {
      const init = { bubbles: true, pointerId: 1, button: 0, clientX, clientY };
      grid.dispatchEvent(new PointerEvent("pointerdown", init));
      grid.dispatchEvent(new PointerEvent("pointerup", init));
    });
  await press(rect.left + grid.clientWidth + 3, rect.top + 30);
  await press(rect.left + 76, rect.top + grid.clientHeight + 3);
  expect(opened).toEqual(["https://example.com/"]);

  // Moving the selection cancels the previous cell read; the active cell the grid names must always
  // be one its reader grid renders.
  const dangling: string[] = [];
  const watcher = new MutationObserver(() => {
    const id = grid.getAttribute("aria-activedescendant");
    if (id !== null && !document.getElementById(id)) dangling.push(id);
  });
  watcher.observe(grid, { attributes: true, childList: true, subtree: true });
  grid.focus();
  for (let step = 0; step < 4; step++) await userEvent.keyboard("{ArrowDown}");
  await vi.waitFor(() => {
    const id = grid.getAttribute("aria-activedescendant");
    expect(id).toMatch(/-office-cell-\d+-\d+$/);
    expect(document.getElementById(id ?? "")).not.toBeNull();
  });
  watcher.disconnect();
  expect(dangling).toEqual([]);
  expect(errors).toEqual([]);
});
