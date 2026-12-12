// Ported from t3code (MIT), scripts/scenarios/semicolon-csv-keeps-names-in-one-column.e2e.ts, scripts/scenarios/semicolon-csv-after-blank-line.e2e.ts, scripts/scenarios/large-csv-keeps-position-at-wrapped-end.e2e.ts, scripts/scenarios/preview-copy-all.e2e.ts @ 5769aab5. See ../../src/file-panels/preview/LICENSE.t3code
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import {
  expectFileTabOpen,
  openFileExplorer,
  openFileFromExplorer,
} from "../support/helpers/file-explorer";
import type { WithWorkspace } from "../support/helpers/with-workspace";

const COLD_WORKER_TIMEOUT = 120_000;

// Hidden panes of other tabs stay mounted, so every query goes through the visible file pane.
function filePane(page: Page) {
  return page.getByTestId("workspace-file-pane").filter({ visible: true });
}

function viewport(page: Page) {
  return filePane(page).getByTestId("table-preview-viewport");
}

function status(page: Page) {
  return filePane(page).getByTestId("table-preview-status");
}

function previewRow(page: Page, index: number) {
  return filePane(page).locator(`[data-preview-row="${index}"]`);
}

async function selectFileView(page: Page, view: "Preview" | "Source"): Promise<void> {
  const option = filePane(page).getByTestId("file-panel-bar").getByRole("button", {
    name: view,
    exact: true,
  });
  await option.click();
  await expect(option).toHaveAttribute("aria-selected", "true");
}

async function openWorkspaceFiles(
  page: Page,
  withWorkspace: WithWorkspace,
  files: Record<string, string>,
): Promise<void> {
  const workspace = await withWorkspace({ prefix: "file-preview-csv-" });
  for (const [name, content] of Object.entries(files)) {
    await writeFile(path.join(workspace.repoPath, name), content, "utf8");
  }
  await workspace.navigateTo();
  await openFileExplorer(page);
}

async function openFile(page: Page, name: string): Promise<void> {
  await openFileFromExplorer(page, name);
  await expectFileTabOpen(page, name);
}

const PEOPLE_CSV = "Last, first;Role\nDoe, Jane;Engineer\nRoe, Rick;Designer\nPrince;Artist\n";

const EVENTS_CSV = [
  "Event,Details",
  ...Array.from({ length: 6500 }, (_, index) =>
    index < 6470
      ? `Event ${index + 1},${"completed ".repeat(16)}`
      : `Event ${index + 1},${"long entry wraps in the preview ".repeat(35)}`,
  ),
].join("\n");

/** A textarea that stores the SHA-256 of what is pasted into it, without inserting the text. */
async function installPasteTarget(page: Page): Promise<void> {
  await page.evaluate(() => {
    const target = document.createElement("textarea");
    target.id = "paste-target";
    // Laying out a 1.2 MB paste would stall the page, so the target only hashes it.
    target.addEventListener("paste", (event) => {
      event.preventDefault();
      const text = event.clipboardData?.getData("text/plain") ?? "";
      const digest = crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
      Object.assign(window, { pastedDigest: digest });
    });
    document.body.append(target);
  });
}

async function pastedDigest(page: Page): Promise<string | null> {
  const bytes = await page.evaluate(async () => {
    const pending = (window as unknown as { pastedDigest?: Promise<ArrayBuffer> }).pastedDigest;
    return pending ? Array.from(new Uint8Array(await pending)) : null;
  });
  return bytes ? bytes.join(",") : null;
}

test("Semicolon CSV keeps commas in names", async ({ page, withWorkspace }) => {
  await openWorkspaceFiles(page, withWorkspace, { "people.csv": PEOPLE_CSV });
  await openFile(page, "people.csv");

  await expect(filePane(page).getByRole("cell", { name: "Doe, Jane", exact: true })).toBeVisible({
    timeout: COLD_WORKER_TIMEOUT,
  });
  await expect(
    filePane(page).getByRole("columnheader", { name: "Last, first", exact: true }),
  ).toBeVisible();
});

test("Semicolon CSV after a blank line uses the first nonblank line as the header", async ({
  page,
  withWorkspace,
}) => {
  await openWorkspaceFiles(page, withWorkspace, {
    "inventory.csv": "\r\nItem;Price\r\nBolt;3\r\n",
  });
  await openFile(page, "inventory.csv");

  await expect(filePane(page).getByRole("cell", { name: "Bolt", exact: true })).toBeVisible({
    timeout: COLD_WORKER_TIMEOUT,
  });
  await expect(
    filePane(page).getByRole("columnheader", { name: "Item", exact: true }),
  ).toBeVisible();
  await expect(
    filePane(page).getByRole("columnheader", { name: "Price", exact: true }),
  ).toBeVisible();
});

test("A large CSV preview stays at the end of its wrapped rows when switching file tabs", async ({
  page,
  withWorkspace,
}, testInfo) => {
  test.setTimeout(240_000);
  await openWorkspaceFiles(page, withWorkspace, {
    "events.csv": EVENTS_CSV,
    "notes.txt": "Review notes",
  });
  await openFile(page, "events.csv");
  await expect(status(page)).toContainText("6,500 rows · 2 columns ·", {
    timeout: COLD_WORKER_TIMEOUT,
  });
  await expect(previewRow(page, 1)).toContainText("Event 1", { timeout: COLD_WORKER_TIMEOUT });
  await viewport(page).focus();
  await page.keyboard.press("End");

  const lastRowInView = async () => {
    const row = previewRow(page, 6500);
    if ((await row.count()) === 0) return false;
    if (!(await row.textContent())?.includes("Event 6500")) return false;
    const [rowBox, viewportBox] = await Promise.all([
      row.boundingBox(),
      viewport(page).boundingBox(),
    ]);
    if (!rowBox || !viewportBox) return false;
    const bottom = rowBox.y + rowBox.height;
    return bottom <= viewportBox.y + viewportBox.height + 2 && bottom > viewportBox.y;
  };
  await expect.poll(lastRowInView).toBe(true);

  await openFile(page, "notes.txt");
  // Opening another file replaces the preview tab, so the table mounts again from the explorer.
  await openFile(page, "events.csv");
  try {
    await expect.poll(lastRowInView).toBe(true);
  } finally {
    await page.screenshot({ path: testInfo.outputPath("csv-position-after-switching-back.png") });
  }
});

test("Select all and copy in a table copies the whole file", async ({ page, withWorkspace }) => {
  test.setTimeout(240_000);
  const rows = Array.from({ length: 6500 }, (_, index) => `Event ${index + 1} ${"x".repeat(180)}`);
  const csv = `Event,Status\n${rows.map((row) => `${row},complete`).join("\n")}`;
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await openWorkspaceFiles(page, withWorkspace, { "events.csv": csv });
  await installPasteTarget(page);
  await openFile(page, "events.csv");
  await expect(previewRow(page, 1)).toContainText("Event 1", { timeout: COLD_WORKER_TIMEOUT });

  await viewport(page).focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+c");
  await page.locator("#paste-target").focus();
  await page.keyboard.press("ControlOrMeta+v");

  const expected = Array.from(createHash("sha256").update(csv, "utf8").digest()).join(",");
  await expect.poll(() => pastedDigest(page)).toBe(expected);
});

test("Preview and Source show the same CSV", async ({ page, withWorkspace }) => {
  await openWorkspaceFiles(page, withWorkspace, { "people.csv": PEOPLE_CSV });
  await openFile(page, "people.csv");
  const cell = filePane(page).getByRole("cell", { name: "Doe, Jane", exact: true });
  await expect(cell).toBeVisible({ timeout: COLD_WORKER_TIMEOUT });

  await selectFileView(page, "Source");

  await expect(filePane(page).getByText("Doe, Jane;Engineer")).toBeVisible();
  await expect(cell).toBeHidden();

  await selectFileView(page, "Preview");

  await expect(cell).toBeVisible();
});

test("A TSV opens as a table", async ({ page, withWorkspace }) => {
  await openWorkspaceFiles(page, withWorkspace, { "scores.tsv": "name\tscore\nAda\t10\n" });
  await openFile(page, "scores.tsv");

  await expect(
    filePane(page).getByRole("columnheader", { name: "score", exact: true }),
  ).toBeVisible({ timeout: COLD_WORKER_TIMEOUT });
  await expect(filePane(page).getByRole("cell", { name: "Ada", exact: true })).toBeVisible();
});

test("A record over the 1 MiB limit shows its failure and Source still works", async ({
  page,
  withWorkspace,
}) => {
  await openWorkspaceFiles(page, withWorkspace, {
    "huge.csv": `id,notes\n1,"${"x".repeat(1_100_000)}"\n`,
  });
  await openFile(page, "huge.csv");

  await expect(filePane(page).getByRole("alert")).toContainText(
    "A line or record exceeds the 1 MB preview limit.",
    { timeout: COLD_WORKER_TIMEOUT },
  );
  await expect(filePane(page).getByRole("button", { name: "Try again" })).toBeVisible();
  const downloaded = page.waitForEvent("download");
  await filePane(page).getByRole("button", { name: "Download", exact: true }).click();
  expect((await downloaded).suggestedFilename()).toBe("huge.csv");

  await selectFileView(page, "Source");

  await expect(filePane(page).getByText("id,notes").first()).toBeVisible();
});
