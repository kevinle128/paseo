import { execFileSync } from "node:child_process";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { tarBytes } from "@/file-panels/preview/archive/testing";
import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { fileReadCount, openWorkspaceFile } from "../support/helpers/file-explorer";
import { gotoWorkspace } from "../support/helpers/launcher";
import { seedWorkspace } from "../support/helpers/seed-client";
import { clickSettingsBackToWorkspace, openSettingsSection } from "../support/helpers/settings";

type Workspace = Awaited<ReturnType<typeof seedWorkspace>>;

const seeded: Workspace[] = [];
const MIB = 1024 * 1024;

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

async function openArchive(page: Page, workspace: Workspace, name: string) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await gotoWorkspace(page, workspace.workspaceId);
  await openWorkspaceFile(page, name);
}

async function zipBytes(files: Record<string, string>, compression: "STORE" | "DEFLATE" = "STORE") {
  const zip = new JSZip();
  for (const [name, body] of Object.entries(files)) zip.file(name, body);
  return zip.generateAsync({ type: "nodebuffer", compression });
}

async function exists(target: string): Promise<boolean> {
  return access(target).then(
    () => true,
    () => false,
  );
}

test.describe("Archive preview", () => {
  test.setTimeout(120_000);

  test.afterEach(async () => {
    await Promise.all(seeded.splice(0).map((workspace) => workspace.cleanup()));
  });

  test("a gzip-compressed TAR still lists its files after being renamed to .gz", async ({
    page,
  }) => {
    const workspace = await seed("archive-gz-");
    const scratch = await mkdtemp(path.join(tmpdir(), "archive-gz-"));
    try {
      await writeFile(path.join(scratch, "notes.txt"), "Backup notes\n");
      // macOS tar adds `._` entries unless told not to.
      const gz = execFileSync("tar", ["-czf", "-", "notes.txt"], {
        cwd: scratch,
        env: { ...process.env, COPYFILE_DISABLE: "1" },
      });
      await writeFile(path.join(workspace.repoPath, "backup.gz"), gz);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
    await openArchive(page, workspace, "backup.gz");

    const listing = entriesTable(page);
    await expect(listing.getByRole("button")).toHaveText(["notes.txt"]);
    await listing.getByRole("button", { name: "notes.txt" }).click();
    await expect(visiblePane(page).getByText("Backup notes")).toBeVisible();
    await visiblePane(page).getByRole("button", { name: "Back to archive" }).click();
    await expect(listing.getByRole("button", { name: "notes.txt" })).toBeVisible();
  });

  test("an archive member size uses the French decimal separator", async ({ page }) => {
    const workspace = await seed("archive-fr-");
    await writeFile(
      path.join(workspace.repoPath, "reports.zip"),
      await zipBytes({ "report.txt": "a".repeat(Math.round(1.5 * MIB)) }),
    );
    await page.setViewportSize({ width: 1280, height: 900 });
    await gotoWorkspace(page, workspace.workspaceId);

    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(page.getByTestId("settings-sidebar")).toBeVisible();
    await openSettingsSection(page, "general");
    await page.getByRole("button", { name: "System", exact: true }).click();
    await page.getByRole("menuitem", { name: "Français - French", exact: true }).click();
    await clickSettingsBackToWorkspace(page);

    await openWorkspaceFile(page, "reports.zip");
    const member = visiblePane(page).getByRole("row").filter({ hasText: "report.txt" });
    await expect(member.getByRole("cell").nth(1)).toHaveText("1,5 Mo");
  });

  test("an archive over 50 MiB waits for Load anyway, then lists", async ({ page }) => {
    const workspace = await seed("archive-big-");
    const parts: Record<string, string> = {};
    for (let index = 1; index <= 6; index += 1) parts[`part-${index}.txt`] = "a".repeat(9 * MIB);
    await writeFile(path.join(workspace.repoPath, "big.zip"), await zipBytes(parts));
    const gate = await installDaemonWebSocketGate(page);
    await openArchive(page, workspace, "big.zip");

    const pane = visiblePane(page);
    await expect(pane.getByText("This file is too large to preview")).toBeVisible();
    await expect(pane.getByText("54.0 MB")).toBeVisible();
    await expect(pane.getByRole("button", { name: "Download", exact: true })).toBeVisible();
    await expect(pane.getByRole("table", { name: "Archive entries" })).toHaveCount(0);
    // The size is known from the stat, so the contents are not requested before Load anyway.
    expect(fileReadCount(gate, "big.zip")).toBe(0);

    await pane.getByRole("button", { name: "Load anyway", exact: true }).click();
    await expect(entriesTable(page).getByRole("button")).toHaveCount(6);
    expect(fileReadCount(gate, "big.zip")).toBe(1);

    await entriesTable(page).getByRole("button", { name: "part-1.txt" }).click();
    await expect(pane.getByText("Preview limited to the first 1 MB.")).toBeVisible();
  });

  test("a password-protected ZIP asks for its password", async ({ page }) => {
    const workspace = await seed("archive-locked-");
    const { Uint8ArrayWriter, ZipWriter, TextReader } =
      await import("@zip.js/zip.js/index-native.cjs");
    // The spec runs in Node, which has no `Worker`.
    const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
    await writer.add("public.txt", new TextReader("Public"));
    await writer.add("secret.txt", new TextReader("Unlocked ZIP"), { password: "open me" });
    await writeFile(path.join(workspace.repoPath, "locked.zip"), await writer.close());
    await openArchive(page, workspace, "locked.zip");

    const pane = visiblePane(page);
    const input = pane.getByTestId("file-preview-password-input");
    await expect(input).toBeVisible();
    await input.fill("wrong");
    await input.press("Enter");
    await expect(pane.getByText("The password is incorrect")).toBeVisible();
    await input.fill("open me");
    await input.press("Enter");

    const listing = entriesTable(page);
    await expect(listing.getByRole("button")).toHaveText(["public.txt", "secret.txt"]);
    await listing.getByRole("button", { name: "secret.txt" }).click();
    await expect(pane.getByText("Unlocked ZIP")).toBeVisible();
  });

  test("untrusted entry names show as text and write nothing", async ({ page }) => {
    const workspace = await seed("archive-names-");
    const encode = (value: string) => new TextEncoder().encode(value);
    await writeFile(
      path.join(workspace.repoPath, "names.tar"),
      tarBytes([
        { path: "../escape.txt", bytes: encode("escape body") },
        { path: "/abs/root.txt", bytes: encode("root body") },
      ]),
    );
    await openArchive(page, workspace, "names.tar");

    const pane = visiblePane(page);
    const listing = entriesTable(page);
    await expect(listing.getByRole("button")).toHaveText(["..", "abs"]);
    await listing.getByRole("button", { name: ".." }).click();
    await pane.getByRole("button", { name: "escape.txt" }).click();
    await expect(pane.getByText("escape body")).toBeVisible();
    await expect(pane.getByText("../escape.txt").first()).toBeVisible();

    await pane.getByRole("button", { name: "Back to archive" }).click();
    await pane.getByRole("button", { name: "Parent folder" }).click();
    await listing.getByRole("button", { name: "abs" }).click();
    await pane.getByRole("button", { name: "root.txt" }).click();
    await expect(pane.getByText("root body")).toBeVisible();

    // Names are display text: nothing is extracted next to the workspace or at the root.
    expect(await exists(path.resolve(workspace.repoPath, "..", "escape.txt"))).toBe(false);
    expect(await exists(path.join(workspace.repoPath, "escape.txt"))).toBe(false);
    expect(await exists(path.join(workspace.repoPath, "abs"))).toBe(false);
    expect(await exists("/abs/root.txt")).toBe(false);
  });

  test("a file the worker cannot read still offers Download", async ({ page }) => {
    const workspace = await seed("archive-broken-");
    const body = Buffer.alloc(64);
    for (let index = 0; index < body.length; index += 1) body[index] = (index * 37 + 11) % 256;
    await writeFile(path.join(workspace.repoPath, "broken.zip"), body);
    await openArchive(page, workspace, "broken.zip");

    // The archive panel itself reports the damage, not the generic binary fallback.
    await expect(visiblePane(page).getByText("This is not a readable ZIP archive.")).toBeVisible();
    const download = visiblePane(page).getByRole("button", { name: "Download", exact: true });
    await expect(download).toBeVisible();
    const downloaded = page.waitForEvent("download");
    await download.click();
    expect((await downloaded).suggestedFilename()).toBe("broken.zip");
  });
});
