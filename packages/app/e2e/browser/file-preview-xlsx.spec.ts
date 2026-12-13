// Ported from t3code (MIT), scripts/scenarios/xlsx-*.e2e.ts @ 5769aab5. See ../../src/file-panels/preview/LICENSE.t3code
import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { fileReadCount, openWorkspaceFile } from "../support/helpers/file-explorer";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { getServerId } from "../support/helpers/server-id";
import { waitForWorkspaceInSidebar } from "../support/helpers/workspace-ui";
import {
  hiddenForecastWorkbook,
  linkedMergeWorkbook,
  mergedBudgetWorkbook,
  oversizedWorkbook,
  readingPositionWorkbook,
  threeSheetWorkbook,
} from "../support/helpers/xlsx-fixtures";

/**
 * Only the visible file pane: up to three file tabs stay mounted and the inactive ones are hidden,
 * so a second workbook's tablist and grid can come first in the document.
 */
function filePane(page: Page) {
  return page.getByTestId("workspace-file-pane").filter({ visible: true });
}

/** Waits for the first painted frame: the grey header corner follows the blank white canvas. */
async function waitForPaintedGrid(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const pane = [
          ...document.querySelectorAll<HTMLElement>('[data-testid="workspace-file-pane"]'),
        ].find((element) => element.offsetParent !== null);
        const canvas = pane?.querySelector<HTMLCanvasElement>('[role="grid"] canvas');
        const corner = canvas?.getContext("2d")?.getImageData(5, 5, 1, 1).data;
        return !!corner && corner[3] === 255 && corner[0]! < 250;
      }),
    )
    .toBe(true);
}

/** Where a point of the visible grid's canvas is on the page. */
function canvasPoint(page: Page, point: { x: number; y: number }) {
  return page.evaluate(({ x, y }) => {
    const pane = [
      ...document.querySelectorAll<HTMLElement>('[data-testid="workspace-file-pane"]'),
    ].find((element) => element.offsetParent !== null);
    const rect = pane?.querySelector('[role="grid"] canvas')?.getBoundingClientRect();
    if (!rect) throw new Error("The grid canvas is not rendered");
    return { x: rect.x + x, y: rect.y + y };
  }, point);
}

async function clickAt(page: Page, point: { x: number; y: number }): Promise<void> {
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.up();
}

/**
 * The row and column of the grid's active cell, or null while the grid has no active cell: the grid
 * names one only after its worker has returned the selected cell, so a read may come first.
 */
async function readActiveCell(grid: Locator): Promise<{ row: number; col: number } | null> {
  const id = await grid.getAttribute("aria-activedescendant");
  const match = /-office-cell-(\d+)-(\d+)$/.exec(id ?? "");
  return match ? { row: Number(match[1]), col: Number(match[2]) } : null;
}

/** Waits until the grid has an active cell, then returns it. */
async function activeCell(grid: Locator): Promise<{ row: number; col: number }> {
  await expect.poll(() => readActiveCell(grid)).not.toBeNull();
  const cell = await readActiveCell(grid);
  if (!cell) throw new Error("The grid has no active cell");
  return cell;
}

async function writeWorkbook(repoPath: string, name: string, bytes: Uint8Array): Promise<void> {
  await writeFile(path.join(repoPath, name), bytes);
}

/** Presses ArrowRight twice on the focused sheet tab before the worker can report the first switch. */
function pressRightTwice(page: Page): Promise<null> {
  return page.evaluate(() => {
    const pane = [
      ...document.querySelectorAll<HTMLElement>('[data-testid="workspace-file-pane"]'),
    ].find((element) => element.offsetParent !== null)!;
    const first = pane.querySelector<HTMLButtonElement>(
      '[role="tablist"] [role="tab"][aria-selected="true"]',
    )!;
    first.focus();
    for (let press = 0; press < 2; press++)
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
      );
    return null;
  });
}

/** The name of the grid in the visible pane. */
function gridBesideTabs(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const pane = [
      ...document.querySelectorAll<HTMLElement>('[data-testid="workspace-file-pane"]'),
    ].find((element) => element.offsetParent !== null)!;
    return pane.querySelector('[role="grid"]')?.getAttribute("aria-label") ?? null;
  });
}

/** Presses ArrowRight once, then a second time right after the first switch's reply reaches the page. */
function pressRightAfterSwitchReply(
  page: Page,
): Promise<{ ok: boolean; selectedAtSecondPress: string | null }> {
  return page.evaluate(async () => {
    const pane = [
      ...document.querySelectorAll<HTMLElement>('[data-testid="workspace-file-pane"]'),
    ].find((element) => element.offsetParent !== null)!;
    const first = pane.querySelector<HTMLButtonElement>(
      '[role="tablist"] [role="tab"][aria-selected="true"]',
    )!;
    const pressRight = () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
      );
    const postMessage = Worker.prototype.postMessage;
    return await new Promise<{ ok: boolean; selectedAtSecondPress: string | null }>((resolve) => {
      Worker.prototype.postMessage = function (
        this: Worker,
        message: { method?: string; id?: number },
        options?: Transferable[] | StructuredSerializeOptions,
      ) {
        if (message.method === "show") {
          Worker.prototype.postMessage = postMessage;
          const onReply = (event: MessageEvent<{ id: number; ok: boolean }>) => {
            if (event.data.id !== message.id) return;
            this.removeEventListener("message", onReply);
            if (event.data.ok !== true) {
              resolve({ ok: false, selectedAtSecondPress: null });
              return;
            }
            // The worker client has queued the first layout, and React has yet to commit it.
            queueMicrotask(() => {
              const selected = first.getAttribute("aria-selected");
              pressRight();
              resolve({ ok: true, selectedAtSecondPress: selected });
            });
          };
          this.addEventListener("message", onReply);
        }
        Reflect.apply(postMessage, this, [message, options]);
      };
      first.focus();
      pressRight();
    });
  });
}

/**
 * Drops the next switch to the second sheet on its way to the real worker. The worker client is
 * built inside the viewer with no seam for a test to hand it a clock, so the real call timeout runs.
 */
function dropNextSheetSwitch(page: Page): Promise<null> {
  return page.evaluate(() => {
    const postMessage = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (
      this: Worker,
      request: { method?: string; input?: { sheet?: number } },
      options?: Transferable[] | StructuredSerializeOptions,
    ) {
      // Simulate one blocked sheet load, with every other worker call allowed.
      if (request.method === "show" && request.input?.sheet === 1) {
        Worker.prototype.postMessage = postMessage;
        return;
      }
      Reflect.apply(postMessage, this, [request, options]);
    };
    return null;
  });
}

/**
 * Stalls one switch to the second sheet, and marks the page when a replacement worker asks for the
 * first sheet's frame. The same seam note as for a dropped switch applies.
 */
function stallNextSheetSwitch(page: Page): Promise<null> {
  return page.evaluate(() => {
    const postMessage = Worker.prototype.postMessage;
    let stalledWorker: Worker | undefined;
    Worker.prototype.postMessage = function (
      this: Worker,
      request: { method?: string; input?: { sheet?: number } },
      options?: Transferable[] | StructuredSerializeOptions,
    ) {
      if (request.method === "show" && request.input?.sheet === 1 && stalledWorker === undefined) {
        // oxlint-disable-next-line typescript/no-this-alias -- the script has to tell the stalled worker from its replacement
        stalledWorker = this;
        return;
      }
      if (
        stalledWorker &&
        this !== stalledWorker &&
        request.method === "frame" &&
        request.input?.sheet === 0
      ) {
        Worker.prototype.postMessage = postMessage;
        document.documentElement.dataset.recoveredOverview = "true";
      }
      Reflect.apply(postMessage, this, [request, options]);
    };
    return null;
  });
}

// The pane-focus binding on Cmd+Shift+Arrow is macOS only, and the app reads the platform from the
// user agent, so the shortcut tests run once as macOS and once as the host's own platform.
const MAC_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const SHORTCUT_PLATFORMS = [
  { name: "macOS", userAgent: MAC_USER_AGENT, modifier: "Meta" },
  { name: "host platform", userAgent: undefined, modifier: "ControlOrMeta" },
] as const;

test.describe("Excel file preview", () => {
  test.setTimeout(120_000);

  test("opens a workbook through the daemon and follows a change", async ({
    page,
    withWorkspace,
  }) => {
    const gate = await installDaemonWebSocketGate(page);
    const workspace = await withWorkspace({ prefix: "file-preview-xlsx-" });
    const file = path.join(workspace.repoPath, "budget.xlsx");
    await writeFile(file, await threeSheetWorkbook());
    await workspace.navigateTo();
    await openWorkspaceFile(page, "budget.xlsx");

    const pane = filePane(page);
    // Cold engine compile: the first grid can take a while.
    await expect(pane.getByRole("grid", { name: "Overview", exact: true })).toBeVisible({
      timeout: 120_000,
    });
    for (const name of ["Overview", "Actuals", "Forecast"])
      await expect(pane.getByRole("tab", { name, exact: true })).toBeVisible();
    await expect(pane.getByRole("gridcell", { name: "A1", exact: true })).toHaveText("1");
    await expect(pane.getByText("3 sheets")).toBeVisible();
    expect(fileReadCount(gate, "budget.xlsx")).toBe(1);

    // The watcher reloads the file through the same bounded read.
    await writeFile(file, await threeSheetWorkbook(9));
    await expect(pane.getByRole("gridcell", { name: "A1", exact: true })).toHaveText("9", {
      timeout: 60_000,
    });
  });

  test("a workbook over 50 MiB waits for Load anyway", async ({ page, withWorkspace }) => {
    const gate = await installDaemonWebSocketGate(page);
    const workspace = await withWorkspace({ prefix: "file-preview-xlsx-" });
    await writeWorkbook(workspace.repoPath, "budget.xlsx", await oversizedWorkbook());
    await workspace.navigateTo();
    await openWorkspaceFile(page, "budget.xlsx");

    const pane = filePane(page);
    await expect(pane.getByRole("button", { name: "Load anyway", exact: true })).toBeVisible({
      timeout: 60_000,
    });
    await expect(pane.getByText(/^5\d\.\d MB$/)).toBeVisible();
    await expect(pane.getByTestId("file-preview-download")).toBeVisible();
    await expect(pane.getByRole("grid")).toHaveCount(0);
    expect(fileReadCount(gate, "budget.xlsx")).toBe(0);

    await pane.getByRole("button", { name: "Load anyway", exact: true }).click();
    await expect(pane.getByRole("grid", { name: "Overview", exact: true })).toBeVisible({
      timeout: 120_000,
    });
    expect(fileReadCount(gate, "budget.xlsx")).toBe(1);
    await expect(pane.getByRole("button", { name: "Load anyway", exact: true })).toHaveCount(0);
    await expect(pane.getByRole("gridcell", { name: "A1", exact: true })).toHaveText("1");
  });

  test("two rapid right arrows advance two tabs", async ({ page, withWorkspace }) => {
    await installDaemonWebSocketGate(page);
    const workspace = await withWorkspace({ prefix: "file-preview-xlsx-" });
    await writeWorkbook(workspace.repoPath, "budget.xlsx", await threeSheetWorkbook());
    await writeWorkbook(workspace.repoPath, "wraparound.xlsx", await hiddenForecastWorkbook());
    await workspace.navigateTo();
    await openWorkspaceFile(page, "budget.xlsx");

    const budgetTab = page.getByTestId("workspace-tab-file_budget.xlsx");
    await expect(budgetTab).toHaveAttribute("aria-selected", "true");
    // Cold engine compile: the tabs show once the workbook is open.
    await expect(filePane(page).getByRole("tab", { name: "Overview", exact: true })).toBeVisible({
      timeout: 120_000,
    });

    // Deliver both keystrokes before the worker can report the first sheet switch.
    await pressRightTwice(page);
    await expect(filePane(page).getByRole("grid", { name: /Actuals|Forecast/ })).toBeVisible();
    await expect.poll(() => gridBesideTabs(page)).toBe("Forecast");
    // No Paseo shortcut took the arrows: the workbook's tab is still the selected file tab.
    await expect(budgetTab).toHaveAttribute("aria-selected", "true");

    await openWorkspaceFile(page, "wraparound.xlsx");
    const wraparoundTab = page.getByTestId("workspace-tab-file_wraparound.xlsx");
    await expect(wraparoundTab).toHaveAttribute("aria-selected", "true");
    const overview = filePane(page).getByRole("tab", { name: "Overview", exact: true });
    await overview.waitFor({ timeout: 60_000 });

    const { ok: showSucceeded, selectedAtSecondPress } = await pressRightAfterSwitchReply(page);
    expect(showSucceeded).toBe(true);
    expect(selectedAtSecondPress).toBe("true");
    await expect(overview).toBeFocused();
    await expect(overview).toHaveAttribute("aria-selected", "true");
    await expect(filePane(page).getByRole("grid", { name: "Overview", exact: true })).toBeVisible();
    await expect(wraparoundTab).toHaveAttribute("aria-selected", "true");
  });

  test("ArrowDown moves to C3 after clicking the visible side of a merged cell", async ({
    page,
    withWorkspace,
  }) => {
    await installDaemonWebSocketGate(page);
    const workspace = await withWorkspace({ prefix: "file-preview-xlsx-" });
    await writeWorkbook(workspace.repoPath, "budget.xlsx", await mergedBudgetWorkbook());
    await workspace.navigateTo();
    await openWorkspaceFile(page, "budget.xlsx");

    const grid = filePane(page).getByRole("grid", { name: "Budget", exact: true });
    await expect(grid).toBeVisible({ timeout: 120_000 });
    await waitForPaintedGrid(page);
    // The merge starts after the row header and the only preceding visible column (A).
    await clickAt(page, await canvasPoint(page, { x: 132, y: 50 }));
    await expect(
      filePane(page).locator(
        '[role="grid"][aria-label="Budget"]:is([aria-activedescendant$="-office-cell-1-1"], [aria-activedescendant$="-office-cell-1-2"])',
      ),
    ).toBeVisible();
    await page.keyboard.press("ArrowDown");

    await expect(grid).toHaveAttribute("aria-activedescendant", /-office-cell-2-2$/);
  });

  test("ArrowDown stays in the visible grid after following a link to a merged cell", async ({
    page,
    withWorkspace,
  }) => {
    await installDaemonWebSocketGate(page);
    const workspace = await withWorkspace({ prefix: "file-preview-xlsx-" });
    await writeWorkbook(workspace.repoPath, "budget.xlsx", await linkedMergeWorkbook());
    await workspace.navigateTo();
    await openWorkspaceFile(page, "budget.xlsx");

    const grid = filePane(page).getByRole("grid", { name: "Budget", exact: true });
    await expect(grid).toBeVisible({ timeout: 120_000 });
    await waitForPaintedGrid(page);
    // C1 begins after the row header and the visible part of the merge (column B).
    const link = await canvasPoint(page, { x: 132, y: 30 });
    await clickAt(page, { x: link.x, y: link.y + 20 });
    await expect(grid).toHaveAttribute("aria-activedescendant", /-office-cell-1-2$/);
    await clickAt(page, link);
    // Allow either visible address of the merged cell or its stored anchor before testing the move.
    await expect(
      filePane(page).locator(
        '[role="grid"]:is([aria-activedescendant$="-office-cell-0-0"], [aria-activedescendant$="-office-cell-0-1"])',
      ),
    ).toBeVisible();
    await page.keyboard.press("ArrowDown");

    await expect(
      filePane(page).locator('[role="grid"][aria-activedescendant*="-office-cell-1-"]'),
    ).toBeVisible();
    expect(await grid.getAttribute("aria-activedescendant")).toMatch(/-office-cell-1-1$/);
  });

  test("another sheet opens after a sheet switch times out", async ({ page, withWorkspace }) => {
    test.setTimeout(180_000);
    await installDaemonWebSocketGate(page);
    const workspace = await withWorkspace({ prefix: "file-preview-xlsx-" });
    await writeWorkbook(workspace.repoPath, "budget.xlsx", await threeSheetWorkbook());
    await workspace.navigateTo();
    await openWorkspaceFile(page, "budget.xlsx");
    const pane = filePane(page);
    await expect(pane.getByRole("grid", { name: "Overview", exact: true })).toBeVisible({
      timeout: 120_000,
    });

    await dropNextSheetSwitch(page);

    await pane.getByRole("tab", { name: "Actuals", exact: true }).click();
    await expect(pane.getByText("This sheet could not be opened.")).toBeVisible({
      timeout: 40_000,
    });
    await pane.getByRole("tab", { name: "Forecast", exact: true }).click();
    await expect(pane.getByRole("grid", { name: "Forecast", exact: true })).toBeVisible();
    await expect(pane.getByRole("gridcell", { name: "A1", exact: true })).toHaveText("3");
  });

  test("a timed-out sheet keeps the reading position", async ({ page, withWorkspace }) => {
    test.setTimeout(180_000);
    await installDaemonWebSocketGate(page);
    const workspace = await withWorkspace({ prefix: "file-preview-xlsx-" });
    await writeWorkbook(workspace.repoPath, "budget.xlsx", await readingPositionWorkbook());
    await workspace.navigateTo();
    await openWorkspaceFile(page, "budget.xlsx");
    const pane = filePane(page);
    const grid = pane.getByRole("grid", { name: "Overview", exact: true });
    await expect(grid).toBeVisible({ timeout: 120_000 });
    await waitForPaintedGrid(page);
    // A cell in column B, left of the far cell in column D, whatever the window width is.
    await clickAt(page, await canvasPoint(page, { x: 76, y: 30 }));
    await page.keyboard.press("Control+ArrowDown");
    await page.keyboard.press("Control+ArrowRight");
    await page.keyboard.press("Shift+ArrowUp");
    await page.keyboard.press("Shift+ArrowLeft");
    await expect(grid).toHaveAttribute("aria-activedescendant", /-office-cell-198-2$/);
    const scrollTop = () => grid.evaluate((element) => element.scrollTop);
    const scrollLeft = () => grid.evaluate((element) => element.scrollLeft);
    const selectedLeft = await scrollLeft();
    await grid.hover();
    await page.mouse.wheel(300, 2500);
    await expect.poll(scrollTop).toBeGreaterThan(1000);
    await expect.poll(scrollLeft).toBeGreaterThan(selectedLeft);
    const before = { left: await scrollLeft(), top: await scrollTop() };

    await stallNextSheetSwitch(page);

    await pane.getByRole("tab", { name: "Actuals", exact: true }).click();
    await expect(pane.getByText("This sheet could not be opened.")).toBeVisible({
      timeout: 40_000,
    });
    await page
      .locator('html[data-recovered-overview="true"]')
      .waitFor({ state: "attached", timeout: 60_000 });
    await expect.poll(scrollTop).toBeGreaterThan(1000);
    expect({ left: await scrollLeft(), top: await scrollTop() }).toEqual(before);
    await expect(grid).toHaveAttribute("aria-activedescendant", /-office-cell-198-2$/);

    await pane.getByRole("tab", { name: "Forecast", exact: true }).click();
    await expect(pane.getByRole("grid", { name: "Forecast", exact: true })).toHaveAttribute(
      "aria-activedescendant",
      /-office-cell-0-0$/,
    );
  });
});

for (const { name, userAgent, modifier } of SHORTCUT_PLATFORMS) {
  test.describe(`Excel file preview, single pane, ${name}`, () => {
    test.use({ userAgent });

    test("Cmd or Ctrl with Shift and an arrow extends the selection in a single pane", async ({
      page,
      withWorkspace,
    }) => {
      await installDaemonWebSocketGate(page);
      const workspace = await withWorkspace({ prefix: "file-preview-xlsx-" });
      await writeWorkbook(workspace.repoPath, "budget.xlsx", await readingPositionWorkbook());
      await workspace.navigateTo();
      await openWorkspaceFile(page, "budget.xlsx");

      const grid = filePane(page).getByRole("grid", { name: "Overview", exact: true });
      await expect(grid).toBeVisible({ timeout: 120_000 });
      await waitForPaintedGrid(page);
      await clickAt(page, await canvasPoint(page, { x: 76, y: 30 }));
      const start = await activeCell(grid);

      // Paseo binds Cmd+Shift+Arrow to pane focus on macOS; with no pane to move to, the sheet keeps it.
      await page.keyboard.press(`${modifier}+Shift+ArrowDown`);
      await expect
        .poll(async () => (await readActiveCell(grid))?.row ?? -1)
        .toBeGreaterThan(start.row);
      await expect(grid).toBeFocused();
    });
  });
}

for (const { name, userAgent, modifier } of SHORTCUT_PLATFORMS) {
  test.describe(`Excel file preview, pinned grid, ${name}`, () => {
    test.use({ userAgent });

    test("Ctrl or Cmd with an arrow moves the selection, not the pinned grid cell", async ({
      page,
    }) => {
      test.setTimeout(240_000);
      const serverId = getServerId();
      const sheetOwner = await seedMockAgentWorkspace({
        repoPrefix: "xlsx-grid-owner-",
        title: "Grid sheet owner",
      });
      const neighbour = await seedMockAgentWorkspace({
        repoPrefix: "xlsx-grid-neighbour-",
        title: "Grid sheet neighbour",
      });
      await page.setViewportSize({ width: 2200, height: 900 });

      try {
        await writeFile(path.join(sheetOwner.cwd, "budget.xlsx"), await readingPositionWorkbook());
        for (const workspace of [sheetOwner, neighbour])
          await workspace.client.setWorkspacePinned(workspace.workspaceId, true);
        await openAgentRoute(page, sheetOwner);
        await openWorkspaceFile(page, "budget.xlsx");
        await openAgentRoute(page, neighbour);
        for (const workspace of [sheetOwner, neighbour])
          await waitForWorkspaceInSidebar(page, { serverId, workspaceId: workspace.workspaceId });
        await page.locator('[data-testid="sidebar-pinned-grid-mode-2"]:visible').first().click();

        const ownerCell = page.getByTestId(
          `pinned-grid-cell-${serverId}:${sheetOwner.workspaceId}`,
        );
        const neighbourCell = page.getByTestId(
          `pinned-grid-cell-${serverId}:${neighbour.workspaceId}`,
        );
        await expect(ownerCell).toBeVisible({ timeout: 30_000 });
        await expect(neighbourCell).toBeVisible({ timeout: 30_000 });
        const grid = ownerCell.getByRole("grid", { name: "Overview", exact: true });
        await expect(grid).toBeVisible({ timeout: 120_000 });
        await waitForPaintedGrid(page);
        // A cell in column B, left of the far cell in column D, whatever the cell width is.
        await clickAt(page, await canvasPoint(page, { x: 76, y: 30 }));
        await expect(ownerCell.getByTestId("pinned-grid-focus-ring")).toHaveCount(1);
        await expect(grid).toBeFocused();
        const start = await activeCell(grid);

        // With Ctrl or Cmd held, an arrow still belongs to the sheet: it moves the selection, and the
        // pinned grid keeps its focused cell.
        await page.keyboard.press(`${modifier}+ArrowRight`);
        await expect
          .poll(async () => (await readActiveCell(grid))?.col ?? -1)
          .toBeGreaterThan(start.col);
        const afterRight = await activeCell(grid);
        await page.keyboard.press(`${modifier}+ArrowDown`);
        await expect
          .poll(async () => (await readActiveCell(grid))?.row ?? -1)
          .toBeGreaterThan(start.row);
        // The neighbour sits on one side of the owner, so the two horizontal keys cover both cases.
        await page.keyboard.press(`${modifier}+ArrowLeft`);
        await expect
          .poll(async () => (await readActiveCell(grid))?.col ?? Number.MAX_SAFE_INTEGER)
          .toBeLessThan(afterRight.col);
        await expect(grid).toBeFocused();

        // Cmd or Ctrl with Shift and an arrow extends the selection; no pane command takes the key.
        const beforeExtend = await activeCell(grid);
        await page.keyboard.press(`${modifier}+Shift+ArrowUp`);
        await expect
          .poll(async () => (await readActiveCell(grid))?.row ?? Number.MAX_SAFE_INTEGER)
          .toBeLessThan(beforeExtend.row);

        // Enter belongs to the sheet too. This is a smoke check: the cell shows the sheet with no agent tab
        // docked beside it, so it cannot see a composer take the key. The selector entry is what guards that.
        const beforeEnter = await activeCell(grid);
        await page.keyboard.press("Enter");
        await expect
          .poll(async () => (await readActiveCell(grid))?.row ?? -1)
          .not.toBe(beforeEnter.row);
        await expect(grid).toBeFocused();
        await expect(ownerCell.getByTestId("pinned-grid-focus-ring")).toHaveCount(1);
        await expect(neighbourCell.getByTestId("pinned-grid-focus-ring")).toHaveCount(0);
      } finally {
        await neighbour.cleanup();
        await sheetOwner.cleanup();
      }
    });
  });
}
