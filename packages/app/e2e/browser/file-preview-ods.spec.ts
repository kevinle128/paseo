// Ported from t3code (MIT), scripts/scenarios/ods-*.e2e.ts @ 5769aab5. See ../../src/file-panels/preview/LICENSE.t3code
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { fileReadCount, openWorkspaceFile } from "../support/helpers/file-explorer";
import {
  cellOds,
  oversizedOds,
  shipmentsOds,
  TIME_ONLY_ODS,
} from "../support/helpers/ods-fixtures";
import type { WithWorkspace } from "../support/helpers/with-workspace";

// Up to 3 file tabs stay mounted and hidden, so every query goes through the visible file pane.
function filePane(page: Page) {
  return page.getByTestId("workspace-file-pane").filter({ visible: true });
}

async function openOds(
  page: Page,
  withWorkspace: WithWorkspace,
  name: string,
  content: Uint8Array,
) {
  const gate = await installDaemonWebSocketGate(page);
  const workspace = await withWorkspace({ prefix: "file-preview-ods-" });
  const file = path.join(workspace.repoPath, name);
  await writeFile(file, content);
  await workspace.navigateTo();
  await openWorkspaceFile(page, name);
  return { gate, file };
}

test.describe("OpenDocument spreadsheet preview", () => {
  // The first document preview loads its worker.
  test.setTimeout(120_000);

  test("Select All and Copy in an ODS preview includes the last row", async ({
    page,
    withWorkspace,
  }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await openOds(page, withWorkspace, "shipments.ods", await shipmentsOds());

    const pane = filePane(page);
    const first = pane.getByRole("cell", { name: "Shipment 1", exact: true });
    await expect(first).toBeVisible({ timeout: 60_000 });
    // The paste target sits at the bottom right, away from the table.
    await page.evaluate(() => {
      const target = document.createElement("textarea");
      target.setAttribute("aria-label", "Pasted rows");
      Object.assign(target.style, {
        position: "fixed",
        zIndex: "99999",
        right: "24px",
        bottom: "24px",
        width: "240px",
        height: "360px",
        color: "white",
        background: "black",
      });
      document.body.append(target);
    });
    // The worker sends the text of the sheet after the first rows; a copy before it arrives holds
    // nothing, so the copy waits for it.
    await expect(pane.getByTestId("ods-sheet-status")).toHaveAttribute("data-copy-ready", "true", {
      timeout: 30_000,
    });

    await first.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("ControlOrMeta+c");
    const pasteTarget = page.getByLabel("Pasted rows");
    await pasteTarget.focus();
    await page.keyboard.press("ControlOrMeta+v");

    // Rows 33 to 150 were never on screen before the copy.
    const pasted = await pasteTarget.inputValue();
    expect(pasted.replaceAll("\r\n", "\n").split("\n")).toEqual([
      ...Array.from({ length: 147 }, (_, index) => `Shipment ${index + 1}`),
      "-12.50",
      "'+3",
      "Final shipment",
    ]);
  });

  test("An ODS time cell without a display paragraph shows its value", async ({
    page,
    withWorkspace,
  }) => {
    await openOds(page, withWorkspace, "shifts.ods", Buffer.from(TIME_ONLY_ODS, "base64"));

    const pane = filePane(page);
    await expect(pane.getByText("Sheet 1 of 1", { exact: false })).toBeVisible({
      timeout: 60_000,
    });
    await expect(pane.getByText("PT03H30M00S")).toBeVisible();
  });

  test("opens an ODS through the daemon and follows a disk change", async ({
    page,
    withWorkspace,
  }) => {
    const { gate, file } = await openOds(
      page,
      withWorkspace,
      "budget.ods",
      await cellOds("First value"),
    );

    const pane = filePane(page);
    await expect(pane.getByRole("cell", { name: "First value", exact: true })).toBeVisible({
      timeout: 60_000,
    });
    await expect(pane.getByText("Sheet 1 of 1", { exact: false })).toBeVisible();
    expect(fileReadCount(gate, "budget.ods")).toBe(1);

    // The watcher reloads the file through the same bounded read.
    await writeFile(file, await cellOds("Revised value"));
    await expect(pane.getByRole("cell", { name: "Revised value", exact: true })).toBeVisible({
      timeout: 60_000,
    });
  });

  test("an ODS over 50 MiB waits for Load anyway", async ({ page, withWorkspace }) => {
    const { gate } = await openOds(page, withWorkspace, "big.ods", await oversizedOds());

    const pane = filePane(page);
    await expect(pane.getByText("This file is too large to preview")).toBeVisible({
      timeout: 60_000,
    });
    await expect(pane.getByText(/^5\d\.\d MB$/)).toBeVisible();
    await expect(pane.getByRole("button", { name: "Load anyway", exact: true })).toBeVisible();
    await expect(pane.getByTestId("file-preview-download")).toBeVisible();
    // The file handle refuses a capped read from the stat size, so nothing was requested.
    expect(fileReadCount(gate, "big.ods")).toBe(0);

    await pane.getByRole("button", { name: "Load anyway", exact: true }).click();
    await expect(
      pane.getByText("The expanded document is too large to preview safely."),
    ).toBeVisible({ timeout: 90_000 });
    expect(fileReadCount(gate, "big.ods")).toBe(1);
    await expect(pane.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    await expect(pane.getByTestId("file-preview-download")).toBeVisible();
  });

  test("a damaged ODS keeps Download, and Download saves the file", async ({
    page,
    withWorkspace,
  }) => {
    // NUL and bytes that are not valid UTF-8, so a text round trip in the download path would fail.
    const bytes = new Uint8Array([
      0x00, 0xff, 0x6e, 0x6f, 0x74, 0x20, 0x7a, 0x69, 0x70, 0xc3, 0x80, 0xfe,
    ]);
    await openOds(page, withWorkspace, "broken.ods", bytes);

    const pane = filePane(page);
    await expect(pane.getByText("This is not a readable ZIP archive.")).toBeVisible({
      timeout: 60_000,
    });
    await expect(pane.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    const downloaded = page.waitForEvent("download");
    await pane.getByTestId("file-preview-download").click();
    const download = await downloaded;
    expect(download.suggestedFilename()).toBe("broken.ods");
    const savedPath = await download.path();
    expect(new Uint8Array(await readFile(savedPath))).toEqual(bytes);
  });
});
