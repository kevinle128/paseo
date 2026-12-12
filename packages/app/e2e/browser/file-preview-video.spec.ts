import { copyFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import {
  expectFileTabOpen,
  openFileExplorer,
  openFileFromExplorer,
} from "../support/helpers/file-explorer";
import { gotoWorkspace } from "../support/helpers/launcher";
import { seedWorkspace } from "../support/helpers/seed-client";

const FIXTURES = path.resolve(__dirname, "../fixtures/video");
const UNPLAYABLE_TEXT = "This video can't be played on this device";

declare global {
  interface Window {
    __videoRetryLeftFailure?: boolean;
  }
}

type Workspace = Awaited<ReturnType<typeof seedWorkspace>>;

const seeded: Workspace[] = [];

/** Seeds a workspace; `afterEach` removes its project from the daemon. */
async function seed(repoPrefix: string): Promise<Workspace> {
  const workspace = await seedWorkspace({ repoPrefix });
  seeded.push(workspace);
  return workspace;
}

async function openVideoFile(page: Page, workspaceId: string, name: string) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await gotoWorkspace(page, workspaceId);
  await openFileExplorer(page);
  await openFileFromExplorer(page, name);
  await expectFileTabOpen(page, name);
}

/** Seeks to 0.5 s and reports whether the frame drawn there has a non-black center pixel. */
function frameHasPicture(video: Locator): Promise<boolean> {
  return video.evaluate(async (element: HTMLVideoElement) => {
    if (element.readyState < 1)
      await new Promise((r) => element.addEventListener("loadedmetadata", r, { once: true }));
    const seeked = new Promise((r) => element.addEventListener("seeked", r, { once: true }));
    element.currentTime = 0.5;
    await seeked;
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 48;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no 2d context");
    context.drawImage(element, 0, 0, 64, 48);
    const [r, g, b] = context.getImageData(32, 24, 1, 1).data;
    return r + g + b > 0;
  });
}

/** Runs in the page: sets `__videoRetryLeftFailure` once the unplayable view is gone. */
function watchFailureViewLeaves(): void {
  window.__videoRetryLeftFailure = false;
  const observer = new MutationObserver(() => {
    if (document.querySelector('[data-testid="video-file-preview-unplayable"]')) return;
    window.__videoRetryLeftFailure = true;
    observer.disconnect();
  });
  observer.observe(document.body, { childList: true, subtree: true });
}

function retryLeftFailure(page: Page): Promise<boolean> {
  return page.evaluate(() => window.__videoRetryLeftFailure === true);
}

test.describe("Video preview", () => {
  test.afterEach(async () => {
    await Promise.all(seeded.splice(0).map((workspace) => workspace.cleanup()));
  });

  test("shows the picture of a WebM file and seeks in it", async ({ page }, testInfo) => {
    const workspace = await seed("video-preview-");
    await copyFile(path.join(FIXTURES, "clip.webm"), path.join(workspace.repoPath, "clip.webm"));

    await openVideoFile(page, workspace.workspaceId, "clip.webm");

    const video = page.getByTestId("video-file-preview");
    await expect(video).toBeVisible();
    const box = await video.boundingBox();
    expect(box?.width).toBeGreaterThan(0);
    expect(box?.height).toBeGreaterThan(0);
    await expect(video).toHaveAttribute("controls", "");
    expect(await frameHasPicture(video)).toBe(true);
    await testInfo.attach("video-preview-webm.png", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  });

  test("offers Try again and Download for a video the browser cannot play", async ({
    page,
  }, testInfo) => {
    const workspace = await seed("video-unplayable-");
    const source = await readFile(path.join(FIXTURES, "clip.avi"));
    await writeFile(path.join(workspace.repoPath, "clip.avi"), source);

    await openVideoFile(page, workspace.workspaceId, "clip.avi");

    const unplayable = page.getByTestId("video-file-preview-unplayable");
    await expect(unplayable.getByText(UNPLAYABLE_TEXT)).toBeVisible();
    await expect(unplayable.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    await expect(unplayable.getByRole("button", { name: "Download", exact: true })).toBeVisible();

    // The retry leaves the failure view and comes back to it. A small file can do both between two
    // polls, so an observer installed before the click records that the view went away.
    await page.evaluate(watchFailureViewLeaves);
    await unplayable.getByRole("button", { name: "Try again", exact: true }).click();
    await expect.poll(() => retryLeftFailure(page)).toBe(true);
    await expect(unplayable.getByText(UNPLAYABLE_TEXT)).toBeVisible();
    await expect(unplayable.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    await expect(unplayable.getByRole("button", { name: "Download", exact: true })).toBeVisible();

    const downloaded = page.waitForEvent("download");
    await unplayable.getByRole("button", { name: "Download", exact: true }).click();
    const download = await downloaded;
    expect(download.suggestedFilename()).toBe("clip.avi");
    const saved = testInfo.outputPath("downloaded.avi");
    await download.saveAs(saved);
    expect(await readFile(saved)).toEqual(source);
  });

  test("shows the new file after it changes on disk", async ({ page }) => {
    const workspace = await seed("video-change-");
    const file = path.join(workspace.repoPath, "movie.webm");
    await writeFile(file, await readFile(path.join(FIXTURES, "clip.avi")));

    await openVideoFile(page, workspace.workspaceId, "movie.webm");
    const unplayable = page.getByTestId("video-file-preview-unplayable");
    await expect(unplayable.getByText(UNPLAYABLE_TEXT)).toBeVisible();

    await writeFile(file, await readFile(path.join(FIXTURES, "clip.webm")));

    await expect(page.getByTestId("video-file-preview-unplayable")).toHaveCount(0);
    const video = page.getByTestId("video-file-preview");
    await expect(video).toBeVisible();
    expect(await frameHasPicture(video)).toBe(true);
  });
});
