import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import { openSidePanel } from "./side-panel.electron.mjs";

const fixturesDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../app/e2e/fixtures/video",
);

// `workspace-file-close-` is followed by the base64url form of the file path.
const CLOSE_BUTTON_SUFFIX = { "clip.webm": "Y2xpcC53ZWJt", "clip.mp4": "Y2xpcC5tcDQ" };

export function seedVideoPreviewFixtures(workspaceDir) {
  fs.mkdirSync(workspaceDir, { recursive: true });
  for (const name of ["clip.webm", "clip.mp4"]) {
    fs.copyFileSync(path.join(fixturesDir, name), path.join(workspaceDir, name));
  }
}

async function switchToWorkspace(page, serverId, workspaceId) {
  const row = page.getByTestId(`sidebar-workspace-row-${serverId}:${workspaceId}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
  await expect(page).toHaveURL(new RegExp(`/workspace/${workspaceId}$`), { timeout: 30_000 });
}

/** Opens the Explorer on its Files view. Returns true when this call had to open the Explorer. */
async function openFilesExplorer(page) {
  const toggle = page.getByTestId("workspace-explorer-toggle").filter({ visible: true }).first();
  await expect(toggle).toBeVisible({ timeout: 30_000 });
  const opened = (await toggle.getAttribute("aria-expanded")) !== "true";
  const sidebar = await openSidePanel(page);
  // The Side panel has no fixed tabs: select Files when it is open, otherwise add it from the launcher.
  const filesTab = sidebar.getByTestId("workspace-tab-files");
  if ((await filesTab.count()) > 0) {
    if ((await filesTab.getAttribute("aria-selected")) !== "true") {
      await filesTab.click({ position: { x: 12, y: 13 } });
    }
  } else {
    const shownLauncher = sidebar.getByTestId("workspace-new-tab-panel").filter({ visible: true });
    if ((await shownLauncher.count()) === 0) {
      await sidebar.getByTestId("workspace-new-tab-button").first().click();
    }
    await shownLauncher.first().getByTestId("workspace-new-tab-files").click();
  }
  await expect(page.getByTestId("file-explorer-tree-scroll")).toBeVisible({ timeout: 30_000 });
  return opened;
}

/** Seeks to 0.5 s and reports the duration, the time reached and whether the frame has a picture. */
async function checkPicture(page, name, screenshotPath) {
  // File tabs stay mounted while hidden, so the earlier file's element can still exist.
  const video = page.getByTestId("video-file-preview").filter({ visible: true });
  await expect(video).toHaveCount(1, { timeout: 30_000 });
  await expect(video).toBeVisible();
  // The harness has no per-evaluation deadline, so each media wait ends on an error or a timeout.
  const result = await video.evaluate(async (element, fileName) => {
    const waitFor = (event) =>
      new Promise((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timer);
          element.removeEventListener(event, onEvent);
          element.removeEventListener("error", onError);
        };
        const onEvent = () => {
          cleanup();
          resolve();
        };
        const onError = () => {
          cleanup();
          const error = element.error;
          reject(
            new Error(
              `${fileName}: media error while waiting for ${event}` +
                (error ? ` (code ${error.code}: ${error.message})` : ""),
            ),
          );
        };
        const timer = setTimeout(() => {
          cleanup();
          reject(
            new Error(`${fileName}: no ${event} within 15 s (readyState ${element.readyState})`),
          );
        }, 15_000);
        element.addEventListener(event, onEvent, { once: true });
        element.addEventListener("error", onError, { once: true });
      });
    if (element.error) {
      throw new Error(
        `${fileName}: media error (code ${element.error.code}: ${element.error.message})`,
      );
    }
    if (element.readyState < 1) await waitFor("loadedmetadata");
    const seeked = waitFor("seeked");
    element.currentTime = 0.5;
    await seeked;
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 48;
    const context = canvas.getContext("2d");
    context.drawImage(element, 0, 0, 64, 48);
    const [r, g, b] = context.getImageData(32, 24, 1, 1).data;
    return {
      duration: element.duration,
      seekedTo: element.currentTime,
      centerPixel: [r, g, b],
      hasPicture: r + g + b > 0,
    };
  }, name);
  expect(result.hasPicture, `${name} shows a picture`).toBe(true);
  expect(Math.abs(result.seekedTo - 0.5)).toBeLessThan(0.1);
  await page.screenshot({ path: screenshotPath });
  return result;
}

async function openAndCheck(page, name, screenshotPath) {
  // An opened file takes the Side panel's view, so bring the Files tab back for each click.
  await openFilesExplorer(page);
  await page
    .getByTestId("file-explorer-tree-scroll")
    .getByText(name, { exact: true })
    .first()
    .click();
  await expect(page.getByTestId(`workspace-tab-file_${name}`)).toBeVisible({ timeout: 30_000 });
  return checkPicture(page, name, screenshotPath);
}

async function closeFileTab(page, name) {
  const tab = page.getByTestId(`workspace-tab-file_${name}`);
  await tab.click({ position: { x: 12, y: 13 } });
  await tab.hover();
  await page.getByTestId(`workspace-file-close-${CLOSE_BUTTON_SUFFIX[name]}`).click();
  await expect(page.getByTestId(`workspace-tab-file_${name}`)).toHaveCount(0);
}

export async function runVideoPreviewRegression({ page, serverId, workspaceId, artifactDir }) {
  await switchToWorkspace(page, serverId, workspaceId);
  const openedExplorer = await openFilesExplorer(page);

  const webm = await openAndCheck(
    page,
    "clip.webm",
    path.join(artifactDir, "video-preview-webm.png"),
  );
  // H.264: Electron ships the proprietary codecs.
  const mp4 = await openAndCheck(page, "clip.mp4", path.join(artifactDir, "video-preview-mp4.png"));

  // Leave the state later checks expect.
  // Opening a file from the Explorer replaces the previous preview tab, so only clip.mp4 is left.
  await expect(page.getByTestId("workspace-tab-file_clip.webm")).toHaveCount(0);
  await closeFileTab(page, "clip.mp4");
  if (openedExplorer) {
    await page.getByTestId("workspace-explorer-toggle").first().click();
    await expect(page.getByTestId("workspace-explorer-toggle").first()).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  }
  return { webm, mp4 };
}
