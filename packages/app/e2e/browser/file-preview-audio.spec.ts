import { writeFile } from "node:fs/promises";
import path from "node:path";
import { pcmWavBytes } from "@/file-panels/preview/audio/testing";
import { expect, test, type Page } from "../support/fixtures";
import {
  expectFileTabOpen,
  openFileExplorer,
  openFileFromExplorer,
} from "../support/helpers/file-explorer";
import { gotoWorkspace } from "../support/helpers/launcher";
import { seedWorkspace } from "../support/helpers/seed-client";

const AUDIO = '[data-testid="audio-file-preview"]';

declare global {
  interface Window {
    __audioSources?: string[];
  }
}

/** A fixed byte pattern: RIFF header bytes followed by 60 bytes no decoder accepts. */
function brokenWavBytes(): Buffer {
  const body = Buffer.alloc(60);
  for (let index = 0; index < body.length; index += 1) body[index] = (index * 37 + 11) % 256;
  return Buffer.concat([Buffer.from("RIFF"), body]);
}

type Workspace = Awaited<ReturnType<typeof seedWorkspace>>;

const seeded: Workspace[] = [];

/** Seeds a workspace; `afterEach` removes its project from the daemon. */
async function seed(repoPrefix: string): Promise<Workspace> {
  const workspace = await seedWorkspace({ repoPrefix });
  seeded.push(workspace);
  return workspace;
}

async function openAudioFile(page: Page, workspaceId: string, name: string) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await gotoWorkspace(page, workspaceId);
  await openFileExplorer(page);
  await openFileFromExplorer(page, name);
  await expectFileTabOpen(page, name);
}

/** Starts muted playback after a real click: Chromium needs user activation to play media. */
async function playMuted(page: Page) {
  await page
    .getByTestId("workspace-file-pane")
    .first()
    // Inside the pane, clear of the Side panel's resize handle on its leading edge.
    .click({ position: { x: 40, y: 40 } });
  await page.locator(AUDIO).evaluate((audio: HTMLAudioElement) => {
    audio.muted = true;
    return audio.play();
  });
}

function currentTime(page: Page): Promise<number> {
  return page.locator(AUDIO).evaluate((audio: HTMLAudioElement) => audio.currentTime);
}

function duration(page: Page): Promise<number> {
  return page.locator(AUDIO).evaluate((audio: HTMLAudioElement) => audio.duration);
}

function sawNewBlobSource(page: Page, firstUrl: string): Promise<boolean> {
  return page.evaluate(
    (first) =>
      (window.__audioSources ?? []).some((src) => src.startsWith("blob:") && src !== first),
    firstUrl,
  );
}

test.describe("Audio preview", () => {
  test.afterEach(async () => {
    await Promise.all(seeded.splice(0).map((workspace) => workspace.cleanup()));
  });

  test("plays a WAV file from the workspace", async ({ page }) => {
    const workspace = await seed("audio-preview-");
    await writeFile(path.join(workspace.repoPath, "tone.wav"), pcmWavBytes({ seconds: 2 }));

    await openAudioFile(page, workspace.workspaceId, "tone.wav");

    await expect(page.locator(AUDIO)).toBeVisible();
    await playMuted(page);
    await expect.poll(() => currentTime(page)).toBeGreaterThan(0.2);
  });

  test("says an AIFF file cannot be played here and still downloads it", async ({ page }) => {
    const workspace = await seed("audio-aiff-");
    await writeFile(
      path.join(workspace.repoPath, "tone.aiff"),
      Buffer.concat([Buffer.from("FORM"), Buffer.alloc(64)]),
    );

    await openAudioFile(page, workspace.workspaceId, "tone.aiff");

    const unsupported = page.getByTestId("audio-file-preview-unsupported");
    await expect(unsupported.getByText("This audio format can't be played here")).toBeVisible();
    await expect(page.locator(AUDIO)).toHaveCount(0);
    const downloaded = page.waitForEvent("download");
    await unsupported.getByRole("button", { name: "Download", exact: true }).click();
    expect((await downloaded).suggestedFilename()).toBe("tone.aiff");
  });

  test("loads a new version written to the file while it is paused", async ({ page }) => {
    const workspace = await seed("audio-change-");
    const file = path.join(workspace.repoPath, "tone.wav");
    await writeFile(file, pcmWavBytes({ seconds: 2 }));
    await openAudioFile(page, workspace.workspaceId, "tone.wav");
    await expect(page.locator(AUDIO)).toBeVisible();
    await expect.poll(() => duration(page)).toBe(2);

    await writeFile(file, pcmWavBytes({ seconds: 3 }));

    await expect.poll(() => duration(page)).toBe(3);
    await playMuted(page);
    await expect.poll(() => currentTime(page)).toBeGreaterThan(0.2);
  });

  test("offers Try again and Download for a file that cannot be decoded", async ({ page }) => {
    const workspace = await seed("audio-broken-");
    await writeFile(path.join(workspace.repoPath, "broken.wav"), brokenWavBytes());
    // The failure view replaces the player, so the first URL is recorded before it can go away.
    await page.addInitScript(() => {
      window.__audioSources = [];
      const record = () => {
        for (const audio of document.querySelectorAll('audio[data-testid="audio-file-preview"]')) {
          const src = audio.getAttribute("src");
          if (src && window.__audioSources && !window.__audioSources.includes(src)) {
            window.__audioSources.push(src);
          }
        }
      };
      new MutationObserver(record).observe(document, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["src"],
      });
    });

    await openAudioFile(page, workspace.workspaceId, "broken.wav");

    const failure = page.getByTestId("audio-file-preview-failure");
    await expect(failure.getByText("Unable to load audio")).toBeVisible();
    await expect(failure.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    await expect(failure.getByRole("button", { name: "Download", exact: true })).toBeVisible();
    const firstUrl = await page.evaluate(() => window.__audioSources?.[0] ?? "");
    expect(firstUrl).toMatch(/^blob:/);

    await failure.getByRole("button", { name: "Try again", exact: true }).click();

    await expect.poll(() => sawNewBlobSource(page, firstUrl)).toBe(true);
    await expect(failure.getByText("Unable to load audio")).toBeVisible();
    const downloaded = page.waitForEvent("download");
    await failure.getByRole("button", { name: "Download", exact: true }).click();
    expect((await downloaded).suggestedFilename()).toBe("broken.wav");
  });
});
