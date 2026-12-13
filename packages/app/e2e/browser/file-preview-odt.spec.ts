// Ported from t3code (MIT), scripts/scenarios/odt-*.e2e.ts @ 5769aab5. See ../../src/file-panels/preview/LICENSE.t3code
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { fileReadCount, openWorkspaceFile } from "../support/helpers/file-explorer";
import {
  listStartOdt,
  oversizedOdt,
  repeatedTableOdt,
  romanListOdt,
  textOdt,
} from "../support/helpers/odt-fixtures";
import type { WithWorkspace } from "../support/helpers/with-workspace";

const LOCKED_ODT = path.resolve(
  __dirname,
  "../../src/file-panels/preview/open-document/test-fixtures/locked.odt",
);

// Up to 3 file tabs stay mounted and hidden, so every query goes through the visible file pane.
function filePane(page: Page) {
  return page.getByTestId("workspace-file-pane").filter({ visible: true });
}

function documentFrame(page: Page, name: string) {
  return filePane(page).frameLocator(`iframe[title^="${name}"]`);
}

async function openOdt(
  page: Page,
  withWorkspace: WithWorkspace,
  name: string,
  content: Uint8Array,
) {
  const gate = await installDaemonWebSocketGate(page);
  const workspace = await withWorkspace({ prefix: "file-preview-odt-" });
  const file = path.join(workspace.repoPath, name);
  await writeFile(file, content);
  await workspace.navigateTo();
  await openWorkspaceFile(page, name);
  return { gate, file };
}

test.describe("OpenDocument text preview", () => {
  // The first document preview loads its worker.
  test.setTimeout(120_000);

  test("An ODT preview shows every cell of a table stored with repeated rows and cells", async ({
    page,
    withWorkspace,
  }) => {
    await openOdt(page, withWorkspace, "decisions.odt", await repeatedTableOdt());

    await expect(filePane(page).getByText("1 page", { exact: false })).toBeVisible({
      timeout: 60_000,
    });
    const frame = documentFrame(page, "decisions.odt");
    await expect(frame.getByRole("cell", { name: "Approved" }).first()).toBeVisible();
    await expect(frame.getByRole("cell", { name: "Approved" })).toHaveCount(4);
  });

  test("An ODT preview keeps a list's uppercase Roman numeral markers", async ({
    page,
    withWorkspace,
  }) => {
    await openOdt(page, withWorkspace, "procedure.odt", await romanListOdt());

    const frame = documentFrame(page, "procedure.odt");
    await expect(frame.getByText("Prepare the site")).toBeVisible({ timeout: 60_000 });
    const list = frame.locator('ol[type="I"]');
    await expect(list).toHaveCount(1);
    await expect(list).toHaveCSS("list-style-type", "upper-roman");
  });

  test("An ODT preview keeps the first item's explicit number", async ({ page, withWorkspace }) => {
    await openOdt(page, withWorkspace, "steps.odt", await listStartOdt());

    const first = documentFrame(page, "steps.odt").getByRole("listitem").first();
    await expect(first).toBeVisible({ timeout: 60_000 });
    await expect(first).toHaveAttribute("value", "4");
    await expect(first).toHaveJSProperty("value", 4);
  });

  test("opens an ODT through the daemon and follows a disk change", async ({
    page,
    withWorkspace,
  }) => {
    const { gate, file } = await openOdt(
      page,
      withWorkspace,
      "notes.odt",
      await textOdt("First text"),
    );

    const frame = documentFrame(page, "notes.odt");
    await expect(frame.getByText("First text")).toBeVisible({ timeout: 60_000 });
    await expect(filePane(page).getByText("1 page", { exact: false })).toBeVisible();
    expect(fileReadCount(gate, "notes.odt")).toBe(1);

    // The watcher reloads the file through the same bounded read.
    await writeFile(file, await textOdt("Revised text"));
    await expect(frame.getByText("Revised text")).toBeVisible({ timeout: 60_000 });
  });

  test("an encrypted ODT asks for its password", async ({ page, withWorkspace }) => {
    await openOdt(page, withWorkspace, "locked.odt", await readFile(LOCKED_ODT));

    const pane = filePane(page);
    const field = pane.getByTestId("file-preview-password-input");
    await expect(field).toBeVisible({ timeout: 60_000 });
    await field.fill("wrong");
    await pane.getByTestId("file-preview-password-submit").click();
    await expect(pane.getByText("The password is incorrect")).toBeVisible();

    await field.fill("open me");
    await pane.getByTestId("file-preview-password-submit").click();
    await expect(documentFrame(page, "locked.odt").getByText("Unlocked Writer")).toBeVisible({
      timeout: 60_000,
    });
  });

  test("an ODT over 50 MiB waits for Load anyway", async ({ page, withWorkspace }) => {
    const { gate } = await openOdt(page, withWorkspace, "big.odt", await oversizedOdt());

    const pane = filePane(page);
    await expect(pane.getByText("This file is too large to preview")).toBeVisible({
      timeout: 60_000,
    });
    await expect(pane.getByText(/^5\d\.\d MB$/)).toBeVisible();
    await expect(pane.getByRole("button", { name: "Load anyway", exact: true })).toBeVisible();
    await expect(pane.getByTestId("file-preview-download")).toBeVisible();
    // The file handle refuses a capped read from the stat size, so nothing was requested.
    expect(fileReadCount(gate, "big.odt")).toBe(0);

    await pane.getByRole("button", { name: "Load anyway", exact: true }).click();
    await expect(
      pane.getByText("The expanded document is too large to preview safely."),
    ).toBeVisible({ timeout: 90_000 });
    expect(fileReadCount(gate, "big.odt")).toBe(1);
    await expect(pane.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    await expect(pane.getByTestId("file-preview-download")).toBeVisible();
  });

  test("a damaged ODT keeps Download, and Download saves the file", async ({
    page,
    withWorkspace,
  }) => {
    await openOdt(page, withWorkspace, "broken.odt", new TextEncoder().encode("not a zip"));

    const pane = filePane(page);
    await expect(pane.getByText("This is not a readable ZIP archive.")).toBeVisible({
      timeout: 60_000,
    });
    await expect(pane.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    const downloaded = page.waitForEvent("download");
    await pane.getByTestId("file-preview-download").click();
    expect((await downloaded).suggestedFilename()).toBe("broken.odt");
  });
});
