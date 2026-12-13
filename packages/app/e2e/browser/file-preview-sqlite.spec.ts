import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { formatFileSize } from "../../src/utils/format-file-size";
import { expect, test, type Page } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { fileReadCount, openWorkspaceFile } from "../support/helpers/file-explorer";
import { largeDatabase, nonSqliteDb, ordersDatabase } from "../support/helpers/sqlite-fixtures";

/**
 * Only the visible file pane: up to three file tabs stay mounted with `display: none`, and the
 * chat outline also renders a `tablist`.
 */
const pane = (page: Page) => page.getByTestId("workspace-file-pane").filter({ visible: true });

/**
 * Writes the bytes beside the target and renames them over it, so the daemon watcher sees one
 * change. A plain write of a 51 MiB file can fire on the truncate and on each chunk.
 */
async function replaceWorkspaceFile(target: string, bytes: Uint8Array): Promise<void> {
  const temporary = `${target}.tmp`;
  await writeFile(temporary, bytes);
  await rename(temporary, target);
}

test.describe("SQLite file preview", () => {
  test.setTimeout(90_000);

  test("opens a SQLite database through the daemon, pages its rows and follows a change", async ({
    page,
    withWorkspace,
  }) => {
    const gate = await installDaemonWebSocketGate(page);
    const workspace = await withWorkspace({ prefix: "file-preview-sqlite-" });
    const file = path.join(workspace.repoPath, "orders.sqlite");
    await writeFile(file, await ordersDatabase());
    await workspace.navigateTo();
    await openWorkspaceFile(page, "orders.sqlite");

    const visible = pane(page);
    await expect(visible.getByRole("table", { name: "orders.sqlite: lines" })).toBeVisible({
      timeout: 30_000,
    });
    await expect(visible.getByRole("columnheader", { name: "n", exact: true })).toBeVisible();
    await expect(visible.getByText("1–50 of 120", { exact: true })).toBeVisible();
    await expect(
      visible.getByText(
        "Read-only. Up to 50 columns and 1,024 characters per cell. Blob contents are omitted.",
      ),
    ).toBeVisible();
    expect(fileReadCount(gate, "orders.sqlite")).toBe(1);

    await visible.getByRole("button", { name: "Next rows", exact: true }).click();
    await expect(visible.getByText("51–100 of 120", { exact: true })).toBeVisible();
    await expect(visible.getByRole("cell").first()).toHaveText("51");

    await visible.getByTestId("sqlite-table-picker").click();
    await page.getByRole("option", { name: "zzInventory (1 row)" }).click();
    await expect(visible.getByRole("cell")).toHaveText(["42"]);

    await visible.getByTestId("sqlite-table-picker").click();
    await page.getByRole("option", { name: "lines (120 rows)" }).click();
    await expect(visible.getByText("1–50 of 120", { exact: true })).toBeVisible();
    await visible.getByRole("button", { name: "Next rows", exact: true }).click();
    await expect(visible.getByText("51–100 of 120", { exact: true })).toBeVisible();

    await replaceWorkspaceFile(file, await ordersDatabase(130));
    await expect(visible.getByRole("status")).toContainText("130 rows");
    await expect(visible.getByText("51–100 of 130", { exact: true })).toBeVisible();
    await expect(visible.getByTestId("file-preview-failure")).toHaveCount(0);
  });

  test("a .db file opens as SQLite only when its bytes are SQLite", async ({
    page,
    withWorkspace,
  }) => {
    await installDaemonWebSocketGate(page);
    const workspace = await withWorkspace({ prefix: "file-preview-sqlite-" });
    await writeFile(path.join(workspace.repoPath, "app.db"), await ordersDatabase());
    await writeFile(path.join(workspace.repoPath, "cache.db"), nonSqliteDb());
    await workspace.navigateTo();

    await openWorkspaceFile(page, "app.db");
    await expect(pane(page).getByRole("table", { name: "app.db: lines" })).toBeVisible({
      timeout: 30_000,
    });

    await openWorkspaceFile(page, "cache.db");
    const visible = pane(page);
    await expect(visible.getByText("Binary preview unavailable", { exact: true })).toBeVisible();
    await expect(visible.getByText(formatFileSize(4096), { exact: true })).toBeVisible();
    await expect(visible.getByRole("table")).toHaveCount(0);
    await expect(visible.getByTestId("sqlite-table-picker")).toHaveCount(0);
    const downloaded = page.waitForEvent("download");
    await visible.getByRole("button", { name: "Download", exact: true }).click();
    const download = await downloaded;
    expect(download.suggestedFilename()).toBe("cache.db");
    const downloadedPath = await download.path();
    expect(new Uint8Array(await readFile(downloadedPath))).toEqual(nonSqliteDb());
  });

  test("a database over 50 MiB waits for Load anyway", async ({ page, withWorkspace }) => {
    const gate = await installDaemonWebSocketGate(page);
    const workspace = await withWorkspace({ prefix: "file-preview-sqlite-" });
    const file = path.join(workspace.repoPath, "big.sqlite");
    const first = await largeDatabase("first");
    await writeFile(file, first);
    await workspace.navigateTo();
    await openWorkspaceFile(page, "big.sqlite");

    const visible = pane(page);
    await expect(
      visible.getByText("This file is too large to preview", { exact: true }),
    ).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      visible.getByText(formatFileSize(first.byteLength), { exact: true }),
    ).toBeVisible();
    await expect(visible.getByRole("button", { name: "Load anyway", exact: true })).toBeVisible();
    await expect(visible.getByTestId("file-preview-download")).toBeVisible();
    await expect(visible.getByRole("table")).toHaveCount(0);
    expect(fileReadCount(gate, "big.sqlite")).toBe(0);

    await visible.getByRole("button", { name: "Load anyway", exact: true }).click();
    await expect(visible.getByRole("table", { name: "big.sqlite: big" })).toBeVisible({
      timeout: 60_000,
    });
    await expect(visible.getByRole("button", { name: "Load anyway", exact: true })).toHaveCount(0);
    await expect(visible.getByRole("cell")).toHaveText(["[blob: 53477376 bytes]", "first"]);
    expect(fileReadCount(gate, "big.sqlite")).toBe(1);

    await replaceWorkspaceFile(file, await largeDatabase("second"));
    await expect(visible.getByRole("cell", { name: "second", exact: true })).toBeVisible({
      timeout: 60_000,
    });
    expect(fileReadCount(gate, "big.sqlite")).toBe(2);
    await expect(visible.getByRole("button", { name: "Load anyway", exact: true })).toHaveCount(0);
  });

  test("a database the engine cannot open shows Try again and Download", async ({
    page,
    withWorkspace,
  }) => {
    await installDaemonWebSocketGate(page);
    const workspace = await withWorkspace({ prefix: "file-preview-sqlite-" });
    // A .sqlite name is typed SQLite by the daemon whatever its bytes are.
    const broken = new Uint8Array(4096).map((_, index) => (index * 31 + 7) % 251);
    await writeFile(path.join(workspace.repoPath, "broken.sqlite"), broken);
    await workspace.navigateTo();
    await openWorkspaceFile(page, "broken.sqlite");

    const failure = pane(page).getByTestId("file-preview-failure");
    await expect(failure).toBeVisible({ timeout: 30_000 });
    await expect(failure).toContainText("not a database");
    await expect(failure.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    const downloaded = page.waitForEvent("download");
    await failure.getByTestId("file-preview-download").click();
    const download = await downloaded;
    expect(download.suggestedFilename()).toBe("broken.sqlite");
    expect(new Uint8Array(await readFile(await download.path()))).toEqual(broken);
  });
});
