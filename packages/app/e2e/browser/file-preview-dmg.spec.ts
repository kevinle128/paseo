import { copyFile, lstat, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { openWorkspaceFile } from "../support/helpers/file-explorer";
import { gotoWorkspace } from "../support/helpers/launcher";
import { seedWorkspace } from "../support/helpers/seed-client";

type Workspace = Awaited<ReturnType<typeof seedWorkspace>>;

const FIXTURES = path.resolve(__dirname, "../fixtures/disk-images");
const seeded: Workspace[] = [];

/** Seeds a workspace; `afterEach` removes its project from the daemon. */
async function seed(repoPrefix: string): Promise<Workspace> {
  const workspace = await seedWorkspace({ repoPrefix });
  seeded.push(workspace);
  return workspace;
}

/** Every locator starts at the visible file pane: hidden file tabs stay mounted. */
function visiblePane(page: Page): Locator {
  return page.getByTestId("workspace-file-pane").filter({ visible: true });
}

function entriesTable(page: Page): Locator {
  return visiblePane(page).getByRole("table", { name: "Archive entries" });
}

async function openImage(page: Page, workspace: Workspace, name: string) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await gotoWorkspace(page, workspace.workspaceId);
  await openWorkspaceFile(page, name);
}

/** Whether anything, a dangling symlink included, sits at `target`. */
async function exists(target: string): Promise<boolean> {
  return lstat(target).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
}

test.describe("Disk image preview", () => {
  test.setTimeout(120_000);

  test.afterEach(async () => {
    await Promise.all(seeded.splice(0).map((workspace) => workspace.cleanup()));
  });

  test("a disk image preview finds files after an empty HFS+ volume", async ({ page }) => {
    const workspace = await seed("dmg-empty-first-");
    await copyFile(
      path.join(FIXTURES, "empty-first-volume.dmg"),
      path.join(workspace.repoPath, "installer.dmg"),
    );
    await openImage(page, workspace, "installer.dmg");

    const pane = visiblePane(page);
    const listing = entriesTable(page);
    await expect(listing.getByRole("button", { name: "Demo.app", exact: true })).toBeVisible();
    await expect(listing.getByRole("button", { name: ".background", exact: true })).toBeVisible();
    await expect(listing.getByText("→ /Applications")).toBeVisible();
    await expect(pane.getByText("Demo 1.0", { exact: true })).toBeVisible();

    for (const folder of ["Demo.app", "Contents", "MacOS"])
      await listing.getByRole("button", { name: folder, exact: true }).click();
    await listing.getByRole("button", { name: "Demo", exact: true }).click();
    await expect(pane.getByText("echo demo")).toBeVisible();
    await pane.getByRole("button", { name: "Back to archive" }).click();
    await expect(listing.getByRole("button", { name: "Demo", exact: true })).toBeVisible();

    // Names are display text: nothing from the image is written next to the workspace.
    expect(await exists(path.join(workspace.repoPath, "Demo.app"))).toBe(false);
    expect(await exists(path.join(workspace.repoPath, ".background"))).toBe(false);
    expect(await exists(path.join(workspace.repoPath, "Applications"))).toBe(false);
  });

  test("a disk image preview still opens a readable volume after an unreadable catalog", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const workspace = await seed("dmg-bad-catalog-");
    await copyFile(
      path.join(FIXTURES, "unreadable-first-catalog.dmg"),
      path.join(workspace.repoPath, "installer.dmg"),
    );
    await openImage(page, workspace, "installer.dmg");

    await expect(
      entriesTable(page).getByRole("button", { name: "Demo.app", exact: true }),
    ).toBeVisible({ timeout: 120_000 });
    await expect(visiblePane(page).getByText("This disk image is damaged.")).toHaveCount(0);
  });

  test("an encrypted disk image shows its failure, and Download saves it", async ({ page }) => {
    const workspace = await seed("dmg-encrypted-");
    const bytes = Buffer.concat([Buffer.from("encrcdsa"), Buffer.alloc(1024)]);
    await writeFile(path.join(workspace.repoPath, "locked.dmg"), bytes);
    await openImage(page, workspace, "locked.dmg");

    const pane = visiblePane(page);
    await expect(pane.getByText("This disk image is encrypted.")).toBeVisible();
    await expect(entriesTable(page)).toHaveCount(0);

    const download = pane.getByRole("button", { name: "Download", exact: true });
    await expect(download).toBeVisible();
    const downloaded = page.waitForEvent("download");
    await download.click();
    const saved = await downloaded;
    expect(saved.suggestedFilename()).toBe("locked.dmg");
    const savedPath = await saved.path();
    expect(Buffer.compare(await readFile(savedPath), bytes)).toBe(0);
  });
});
