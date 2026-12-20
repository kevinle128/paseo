import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { buildDeck } from "../../src/file-panels/preview/office/test-fixtures/deck";
import { expect, test, type Page } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { fileReadCount, openWorkspaceFile } from "../support/helpers/file-explorer";
import type { WithWorkspace } from "../support/helpers/with-workspace";

// Up to 3 file tabs stay mounted and hidden, so every query goes through the visible file pane.
function filePane(page: Page) {
  return page.getByTestId("workspace-file-pane").filter({ visible: true });
}

async function openDeck(
  page: Page,
  withWorkspace: WithWorkspace,
  name: string,
  content: Uint8Array,
) {
  const gate = await installDaemonWebSocketGate(page);
  const workspace = await withWorkspace({ prefix: "file-preview-pptx-" });
  const file = path.join(workspace.repoPath, name);
  await writeFile(file, content);
  await workspace.navigateTo();
  await openWorkspaceFile(page, name);
  return { gate, file };
}

/** The dark opaque pixels of a slide canvas: alpha above 128 and red, green and blue below 100. */
function darkPixelsOf(canvas: HTMLCanvasElement): number {
  const copy = document.createElement("canvas");
  copy.width = canvas.width;
  copy.height = canvas.height;
  const context = copy.getContext("2d");
  if (!context || canvas.width === 0) return 0;
  context.drawImage(canvas, 0, 0);
  const { data } = context.getImageData(0, 0, copy.width, copy.height);
  let dark = 0;
  for (let index = 0; index < data.length; index += 4) {
    if (
      data[index + 3] > 128 &&
      data[index] < 100 &&
      data[index + 1] < 100 &&
      data[index + 2] < 100
    )
      dark += 1;
  }
  return dark;
}

function darkPixels(canvas: Locator): Promise<number> {
  return canvas.evaluate(darkPixelsOf);
}

// A deck opens in the Side panel, so its slide is fitted to that narrower width and has fewer
// pixels than in a full-width pane. A blank canvas has none.
const MIN_DARK_PIXELS_OF_A_DRAWN_SLIDE = 4_000;

async function expectSlideDrawn(page: Page, number: number) {
  const canvas = filePane(page).locator(`[aria-label="Slide ${number}"] canvas`);
  await expect
    .poll(() => darkPixels(canvas), { timeout: 60_000 })
    .toBeGreaterThan(MIN_DARK_PIXELS_OF_A_DRAWN_SLIDE);
}

test.describe("PowerPoint file preview", () => {
  // The first deck preview compiles the engine WASM.
  test.setTimeout(120_000);

  test("opens a PowerPoint file through the daemon and shows its slides", async ({
    page,
    withWorkspace,
  }) => {
    const { gate } = await openDeck(page, withWorkspace, "deck.pptx", await buildDeck());

    const pane = filePane(page);
    await expect(pane.getByText("2 slides · Fit to width")).toBeVisible({ timeout: 60_000 });
    await expect(pane.getByTestId("presentation-position")).toHaveText("Slide 1 of 2");
    await expectSlideDrawn(page, 1);
    await expect(pane.getByRole("note", { name: "Speaker notes" })).toHaveText("Say hello first");
    await expect(pane.getByText("Hidden slide", { exact: true })).toBeVisible();
    expect(fileReadCount(gate, "deck.pptx")).toBe(1);

    await pane.getByTestId("presentation-next").click();
    await expect(pane.getByTestId("presentation-position")).toHaveText("Slide 2 of 2");
  });

  test("a change on disk shows the new deck", async ({ page, withWorkspace }) => {
    const { gate, file } = await openDeck(page, withWorkspace, "deck.pptx", await buildDeck());

    const pane = filePane(page);
    await expect(pane.getByRole("note", { name: "Speaker notes" })).toHaveText("Say hello first", {
      timeout: 60_000,
    });
    await writeFile(file, await buildDeck({ notes: "Revised notes" }));

    await expect(pane.getByRole("note", { name: "Speaker notes" })).toHaveText("Revised notes", {
      timeout: 60_000,
    });
    await expectSlideDrawn(page, 1);
    await expect(pane.getByTestId("file-preview-failure")).toHaveCount(0);
    expect(fileReadCount(gate, "deck.pptx")).toBe(2);
  });

  test("a file over 50 MiB waits for Load anyway, then shows the slides", async ({
    page,
    withWorkspace,
  }) => {
    // Zeros before the archive: the file passes the read cap, and its expanded entries stay small.
    const { gate } = await openDeck(
      page,
      withWorkspace,
      "big.pptx",
      await buildDeck({ padding: 51 * 1024 * 1024 }),
    );

    const pane = filePane(page);
    await expect(pane.getByText("This file is too large to preview")).toBeVisible({
      timeout: 60_000,
    });
    await expect(pane.getByText(/^5\d\.\d MB$/)).toBeVisible();
    await expect(pane.getByRole("button", { name: "Load anyway", exact: true })).toBeVisible();
    await expect(pane.getByTestId("file-preview-download")).toBeVisible();
    // The file handle refuses a capped read from the stat size, so nothing was requested.
    expect(fileReadCount(gate, "big.pptx")).toBe(0);

    await pane.getByRole("button", { name: "Load anyway", exact: true }).click();
    await expect(pane.getByTestId("presentation-position")).toHaveText("Slide 1 of 2", {
      timeout: 90_000,
    });
    await expectSlideDrawn(page, 1);
    expect(fileReadCount(gate, "big.pptx")).toBe(1);
  });

  test("Load anyway still stops a deck whose entries expand past 50 MiB", async ({
    page,
    withWorkspace,
  }) => {
    // Zeros before the archive pass the read cap; a deflated entry of zeros passes the expanded-size limit.
    const { gate } = await openDeck(
      page,
      withWorkspace,
      "expands.pptx",
      await buildDeck({ padding: 51 * 1024 * 1024, filler: 51 * 1024 * 1024 }),
    );

    const pane = filePane(page);
    await expect(pane.getByText("This file is too large to preview")).toBeVisible({
      timeout: 60_000,
    });
    await pane.getByRole("button", { name: "Load anyway", exact: true }).click();
    await expect(
      pane.getByText("The expanded document is too large to preview safely."),
    ).toBeVisible({ timeout: 90_000 });
    await expect(pane.getByTestId("file-preview-download")).toBeVisible();
    await expect(pane.getByTestId("presentation-position")).toHaveCount(0);
    expect(fileReadCount(gate, "expands.pptx")).toBe(1);
  });

  test("a deck that cannot be read shows Try again and Download, and the fixed file opens", async ({
    page,
    withWorkspace,
  }) => {
    const { gate, file } = await openDeck(
      page,
      withWorkspace,
      "bad.pptx",
      new TextEncoder().encode("not a zip"),
    );

    const pane = filePane(page);
    await expect(pane.getByText("This is not a readable ZIP archive.")).toBeVisible({
      timeout: 60_000,
    });
    await expect(pane.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    expect(fileReadCount(gate, "bad.pptx")).toBe(1);
    const downloaded = page.waitForEvent("download");
    await pane.getByTestId("file-preview-download").click();
    expect((await downloaded).suggestedFilename()).toBe("bad.pptx");

    await pane.getByRole("button", { name: "Try again", exact: true }).click();
    await expect.poll(() => fileReadCount(gate, "bad.pptx")).toBe(2);
    await expect(pane.getByText("This is not a readable ZIP archive.")).toBeVisible();

    // A new file version is a new byte array, which mounts a viewer with no state of the old one.
    await writeFile(file, await buildDeck());
    await expect(pane.getByTestId("presentation-position")).toHaveText("Slide 1 of 2", {
      timeout: 60_000,
    });
    await expectSlideDrawn(page, 1);
  });
});
