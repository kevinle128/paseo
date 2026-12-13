import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { DAMAGED_FONT_BYTES, KATEX_FONT_FILES, padFont } from "@/file-panels/preview/font/testing";
import { FONT_PREVIEW_MAX_BYTES } from "@/file-panels/preview/limits";
import { expect, test, type Page } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import {
  expectFileTabOpen,
  openFileExplorer,
  openFileFromExplorer,
} from "../support/helpers/file-explorer";
import { gotoWorkspace } from "../support/helpers/launcher";
import { seedWorkspace } from "../support/helpers/seed-client";

const FRAME = 'iframe[data-testid="font-file-preview"]';
const SAMPLE = "The quick brown fox jumps over the lazy dog.";
const DAMAGED_TEXT = "The font is damaged or unsupported";

type Workspace = Awaited<ReturnType<typeof seedWorkspace>>;

const seeded: Workspace[] = [];

/** Seeds a workspace; `afterEach` removes its project from the daemon. */
async function seed(repoPrefix: string): Promise<Workspace> {
  const workspace = await seedWorkspace({ repoPrefix });
  seeded.push(workspace);
  return workspace;
}

/** Up to 3 file tabs stay mounted with display:none; every locator starts at the visible pane. */
function filePane(page: Page) {
  return page.getByTestId("workspace-file-pane").filter({ visible: true });
}

function katexFont(format: keyof typeof KATEX_FONT_FILES): Promise<Buffer> {
  return readFile(require.resolve(KATEX_FONT_FILES[format]));
}

async function openFont(page: Page, name: string) {
  await openFileFromExplorer(page, name);
  await expectFileTabOpen(page, name);
}

async function openWorkspace(page: Page, workspaceId: string) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await gotoWorkspace(page, workspaceId);
  await openFileExplorer(page);
}

async function expectSpecimen(page: Page, name: string) {
  await expect(filePane(page).locator(FRAME)).toBeVisible();
  await expect(filePane(page).locator(FRAME)).toHaveAttribute("title", name);
  await expect(filePane(page).frameLocator(FRAME).getByText(SAMPLE).first()).toBeVisible();
  await expect(filePane(page).getByText("Binary preview unavailable")).toHaveCount(0);
}

/** How many times the app has read the file's contents from the daemon. */
function fileReadCount(
  gate: Awaited<ReturnType<typeof installDaemonWebSocketGate>>,
  fileName: string,
): number {
  return gate
    .getClientRequests("file_explorer_request")
    .filter((request) => request.mode === "file" && String(request.path).endsWith(fileName)).length;
}

test.describe("Font preview", () => {
  test.afterEach(async () => {
    await Promise.all(seeded.splice(0).map((workspace) => workspace.cleanup()));
  });

  test("shows the specimen of a TrueType and a WOFF2 font", async ({ page }) => {
    const workspace = await seed("font-preview-");
    await writeFile(path.join(workspace.repoPath, "face.ttf"), await katexFont("ttf"));
    await writeFile(path.join(workspace.repoPath, "face.woff2"), await katexFont("woff2"));
    await openWorkspace(page, workspace.workspaceId);

    await openFont(page, "face.ttf");
    await expectSpecimen(page, "face.ttf");
    await openFont(page, "face.woff2");
    await expectSpecimen(page, "face.woff2");
  });

  test("asks before it reads a font past the cap, then shows it", async ({ page }) => {
    test.setTimeout(90_000);
    const workspace = await seed("font-preview-big-");
    await writeFile(
      path.join(workspace.repoPath, "big.ttf"),
      padFont(await katexFont("ttf"), FONT_PREVIEW_MAX_BYTES + 1),
    );
    const gate = await installDaemonWebSocketGate(page);
    await openWorkspace(page, workspace.workspaceId);
    await openFont(page, "big.ttf");

    const pane = filePane(page);
    await expect(
      pane.getByText("This file is too large to preview", { exact: true }),
    ).toBeVisible();
    await expect(pane.getByText("10.0 MB", { exact: true })).toBeVisible();
    await expect(pane.getByRole("button", { name: "Load anyway", exact: true })).toBeVisible();
    await expect(pane.getByRole("button", { name: "Download", exact: true })).toBeVisible();
    await expect(pane.locator(FRAME)).toHaveCount(0);
    expect(fileReadCount(gate, "big.ttf")).toBe(0);

    await pane.getByRole("button", { name: "Load anyway", exact: true }).click();
    await expectSpecimen(page, "big.ttf");
    await expect.poll(() => fileReadCount(gate, "big.ttf")).toBe(1);
  });

  test("shows a damaged font with Download that saves the file", async ({ page }) => {
    const workspace = await seed("font-preview-broken-");
    await writeFile(path.join(workspace.repoPath, "broken.ttf"), DAMAGED_FONT_BYTES);
    await openWorkspace(page, workspace.workspaceId);
    await openFont(page, "broken.ttf");

    const pane = filePane(page);
    await expect(pane.getByText(DAMAGED_TEXT, { exact: true })).toBeVisible();
    const download = page.waitForEvent("download");
    await pane.getByRole("button", { name: "Download", exact: true }).click();
    expect((await download).suggestedFilename()).toBe("broken.ttf");
  });

  test("follows a change on disk", async ({ page }) => {
    const workspace = await seed("font-preview-change-");
    const fontPath = path.join(workspace.repoPath, "face.ttf");
    const ttf = await katexFont("ttf");
    await writeFile(fontPath, ttf);
    await openWorkspace(page, workspace.workspaceId);
    await openFont(page, "face.ttf");
    await expectSpecimen(page, "face.ttf");

    await writeFile(fontPath, DAMAGED_FONT_BYTES);
    await expect(filePane(page).getByText(DAMAGED_TEXT, { exact: true })).toBeVisible();

    await writeFile(fontPath, ttf);
    await expectSpecimen(page, "face.ttf");
  });
});
