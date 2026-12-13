// Ported from t3code (MIT), scripts/scenarios/docx-follows-a-bookmark-chosen-during-layout.e2e.ts and docx-contents-link-stays-cancelled-after-returning.e2e.ts @ 5769aab5. See ../../src/file-panels/preview/LICENSE.t3code
import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { documentWithContents, oversizedDocument } from "../support/helpers/docx-fixtures";
import { fileReadCount, openWorkspaceFile } from "../support/helpers/file-explorer";

/**
 * Holds the document worker's first layout call until the test releases it, so a link pressed
 * "before layout ends" is deterministic. The real worker, engine and layout still run; the script
 * only delays one real message. `sync-docx-worker` asks the worker for an answer that follows every
 * request sent before it.
 */
async function holdDocumentLayout(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const postMessage = Worker.prototype.postMessage;
    let worker: Worker | undefined;
    document.addEventListener("sync-docx-worker", () => {
      const done = (event: MessageEvent<{ id?: number }>) => {
        if (event.data.id !== -1) return;
        worker?.removeEventListener("message", done);
        document.documentElement.dataset.docxWorkerSynced = "true";
      };
      worker?.addEventListener("message", done);
      const sync = { id: -1, method: "bookmark", input: { name: "appendix" } };
      if (worker) Reflect.apply(postMessage, worker, [sync, []]);
    });
    Worker.prototype.postMessage = function (
      this: Worker,
      request: { method?: string },
      options?: Transferable[] | StructuredSerializeOptions,
    ) {
      // oxlint-disable-next-line typescript/no-this-alias -- the init script has to remember which worker it last wrote to
      worker = this;
      // Keep the worker's real provisional layout until the reader follows the link.
      if (request.method === "layout") {
        Worker.prototype.postMessage = postMessage;
        document.addEventListener(
          "resume-docx-layout",
          () => Reflect.apply(postMessage, this, [request, options]),
          { once: true },
        );
        document.documentElement.dataset.docxLayoutHeld = "true";
        return;
      }
      Reflect.apply(postMessage, this, [request, options]);
    };
  });
}

/** Only the visible file pane: an inactive tab stays mounted and hidden. */
function filePane(page: Page) {
  return page.getByTestId("workspace-file-pane").filter({ visible: true });
}

async function waitForLayoutHeld(page: Page): Promise<void> {
  await page.locator('html[data-docx-layout-held="true"]').waitFor({
    state: "attached",
    timeout: 40_000,
  });
}

async function resumeLayout(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.dispatchEvent(new Event("resume-docx-layout"));
  });
}

/** Moves the pointer to the middle of the page column so wheel events scroll it. */
async function pointAtPages(page: Page): Promise<void> {
  const box = await filePane(page).locator("[data-office-pages]").boundingBox();
  if (!box) throw new Error("The page column did not open");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
}

function readCanvasWidth(canvas: HTMLCanvasElement): number {
  return canvas.width;
}

function canvasWidth(canvas: Locator): Promise<number> {
  return canvas.evaluate(readCanvasWidth);
}

function scrollPosition(page: Page): Promise<number> {
  return filePane(page)
    .locator("[data-office-pages]")
    .evaluate((element) => element.scrollTop);
}

test.describe("Word file preview", () => {
  test.setTimeout(120_000);

  test("a slow contents link jumps to the appendix only if the reader stays", async ({
    page,
    withWorkspace,
  }) => {
    await holdDocumentLayout(page);
    await installDaemonWebSocketGate(page);
    const workspace = await withWorkspace({ prefix: "file-preview-docx-" });
    await writeFile(path.join(workspace.repoPath, "guide.docx"), await documentWithContents());
    await workspace.navigateTo();
    await openWorkspaceFile(page, "guide.docx");

    await waitForLayoutHeld(page);
    await filePane(page).getByRole("link", { name: "Appendix", exact: true }).click();
    await resumeLayout(page);
    const appendixPage = filePane(page).locator('[aria-label="Page 21"]');
    await appendixPage.waitFor({ state: "attached" });
    await expect
      .poll(async () => {
        const [pageBox, viewport] = await Promise.all([
          appendixPage.boundingBox(),
          filePane(page).locator("[data-office-pages]").boundingBox(),
        ]);
        return (
          !!pageBox &&
          !!viewport &&
          pageBox.y < viewport.y + viewport.height &&
          pageBox.y + pageBox.height > viewport.y
        );
      })
      .toBe(true);

    // A new open, with a new layout hold, where the reader scrolls before layout ends.
    const tab = page.getByTestId("workspace-tab-file_guide.docx").filter({ visible: true }).first();
    await tab.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Close", exact: true }).click();
    await expect(tab).toHaveCount(0);
    await page.reload();
    await openWorkspaceFile(page, "guide.docx");
    await waitForLayoutHeld(page);
    await filePane(page).getByRole("link", { name: "Appendix", exact: true }).click();
    await pointAtPages(page);
    await page.mouse.wheel(0, 320);
    await expect.poll(() => scrollPosition(page)).toBeGreaterThan(0);
    const readingPosition = await scrollPosition(page);

    await resumeLayout(page);
    await expect(filePane(page).getByText("21 pages")).toBeVisible();
    expect(Math.abs((await scrollPosition(page)) - readingPosition)).toBeLessThan(100);
  });

  test("a slow contents link stays cancelled after scrolling away and back", async ({
    page,
    withWorkspace,
  }) => {
    await holdDocumentLayout(page);
    await installDaemonWebSocketGate(page);
    const workspace = await withWorkspace({ prefix: "file-preview-docx-" });
    await writeFile(path.join(workspace.repoPath, "guide.docx"), await documentWithContents());
    await workspace.navigateTo();
    await openWorkspaceFile(page, "guide.docx");

    await waitForLayoutHeld(page);
    await filePane(page).getByRole("link", { name: "Appendix", exact: true }).click();
    await pointAtPages(page);
    await page.mouse.wheel(0, 320);
    await expect.poll(() => scrollPosition(page)).toBeGreaterThan(0);
    await page.mouse.wheel(0, -320);
    await expect.poll(() => scrollPosition(page)).toBe(0);

    await resumeLayout(page);
    await filePane(page).locator('[aria-label="Page 21"]').waitFor({ state: "attached" });
    await page.evaluate(() => {
      document.dispatchEvent(new Event("sync-docx-worker"));
    });
    await page.locator('html[data-docx-worker-synced="true"]').waitFor({ state: "attached" });
    expect(await scrollPosition(page)).toBe(0);
  });

  test("opens a Word file through the daemon and shows its pages", async ({
    page,
    withWorkspace,
  }) => {
    const gate = await installDaemonWebSocketGate(page);
    const workspace = await withWorkspace({ prefix: "file-preview-docx-" });
    const file = path.join(workspace.repoPath, "guide.docx");
    await writeFile(file, await documentWithContents());
    await workspace.navigateTo();
    await openWorkspaceFile(page, "guide.docx");

    const pane = filePane(page);
    const firstPage = pane.locator('[aria-label="Page 1"]');
    await expect(firstPage).toBeVisible({ timeout: 60_000 });
    const firstCanvas = firstPage.locator("canvas");
    await expect.poll(() => canvasWidth(firstCanvas)).toBeGreaterThan(0);
    await expect(pane.getByRole("link", { name: "Appendix", exact: true })).toBeVisible();
    await expect(pane.getByText("21 pages")).toBeVisible();
    expect(fileReadCount(gate, "guide.docx")).toBe(1);

    // The watcher reloads the file through the same bounded read.
    await writeFile(file, await documentWithContents("Revised"));
    await expect(pane.getByText("Revised")).toBeVisible({ timeout: 60_000 });
  });

  test("a file over 50 MiB waits for Load anyway", async ({ page, withWorkspace }) => {
    const gate = await installDaemonWebSocketGate(page);
    const workspace = await withWorkspace({ prefix: "file-preview-docx-" });
    await writeFile(path.join(workspace.repoPath, "guide.docx"), await oversizedDocument());
    await workspace.navigateTo();
    await openWorkspaceFile(page, "guide.docx");

    const pane = filePane(page);
    await expect(pane.getByRole("button", { name: "Load anyway", exact: true })).toBeVisible({
      timeout: 60_000,
    });
    await expect(pane.getByText(/^5\d\.\d MB$/)).toBeVisible();
    await expect(pane.getByTestId("file-preview-download")).toBeVisible();
    expect(fileReadCount(gate, "guide.docx")).toBe(0);

    await pane.getByRole("button", { name: "Load anyway", exact: true }).click();
    await expect(
      pane.getByText("The expanded document is too large to preview safely."),
    ).toBeVisible({ timeout: 90_000 });
    expect(fileReadCount(gate, "guide.docx")).toBe(1);
    await expect(pane.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    const downloaded = page.waitForEvent("download");
    await pane.getByTestId("file-preview-download").click();
    expect((await downloaded).suggestedFilename()).toBe("guide.docx");
  });
});
