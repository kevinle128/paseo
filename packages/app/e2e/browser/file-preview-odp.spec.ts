import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { fileReadCount, openWorkspaceFile } from "../support/helpers/file-explorer";
import { layeredOdp, oversizedOdp, slidesOdp } from "../support/helpers/odp-fixtures";
import type { WithWorkspace } from "../support/helpers/with-workspace";

// Up to 3 file tabs stay mounted and hidden, so every query goes through the visible file pane.
function filePane(page: Page) {
  return page.getByTestId("workspace-file-pane").filter({ visible: true });
}

function deckFrame(page: Page, name: string) {
  return filePane(page).frameLocator(`iframe[title^="${name}"]`);
}

async function openOdp(
  page: Page,
  withWorkspace: WithWorkspace,
  name: string,
  content: Uint8Array,
) {
  const gate = await installDaemonWebSocketGate(page);
  const workspace = await withWorkspace({ prefix: "file-preview-odp-" });
  const file = path.join(workspace.repoPath, name);
  await writeFile(file, content);
  await workspace.navigateTo();
  await openWorkspaceFile(page, name);
  return { gate, file };
}

test.describe("OpenDocument presentation preview", () => {
  // The first document preview loads its worker.
  test.setTimeout(120_000);

  test("opens an ODP through the daemon, moves between slides, and follows a disk change", async ({
    page,
    withWorkspace,
  }) => {
    const { gate, file } = await openOdp(
      page,
      withWorkspace,
      "deck.odp",
      await slidesOdp(["Opening words", "Closing words"]),
    );

    const pane = filePane(page);
    const frame = deckFrame(page, "deck.odp");
    await expect(frame.getByText("Opening words")).toBeVisible({ timeout: 60_000 });
    await expect(pane.getByText("Slide 1 of 2")).toBeVisible();
    await expect(pane.getByText("2 slides", { exact: false })).toBeVisible();
    expect(fileReadCount(gate, "deck.odp")).toBe(1);

    await pane.getByRole("button", { name: "Next slide" }).click();
    await expect(pane.getByText("Slide 2 of 2")).toBeVisible();
    await expect(frame.getByText("Closing words")).toBeVisible();

    // The watcher reloads the file through the same bounded read.
    await writeFile(file, await slidesOdp(["Revised words"]));
    await expect(frame.getByText("Revised words")).toBeVisible({ timeout: 60_000 });
    await expect(pane.getByText("1 slide", { exact: false })).toBeVisible();
    await expect(pane.getByRole("button", { name: "Next slide" })).toHaveCount(0);
  });

  test("an ODP does not show speaker notes or objects on a hidden layer", async ({
    page,
    withWorkspace,
  }) => {
    await openOdp(page, withWorkspace, "layered.odp", await layeredOdp());

    const frame = deckFrame(page, "layered.odp");
    await expect(frame.getByText("Visible slide text")).toBeVisible({ timeout: 60_000 });
    await expect(frame.getByText("Draft note")).toHaveCount(0);
    await expect(frame.getByText("Printed handout only")).toHaveCount(0);
    await expect(frame.getByText("Speaker only")).toHaveCount(0);
  });

  test("an ODP over 50 MiB waits for Load anyway", async ({ page, withWorkspace }) => {
    const { gate } = await openOdp(page, withWorkspace, "big.odp", await oversizedOdp());

    const pane = filePane(page);
    await expect(pane.getByText("This file is too large to preview")).toBeVisible({
      timeout: 60_000,
    });
    await expect(pane.getByText(/^5\d\.\d MB$/)).toBeVisible();
    await expect(pane.getByRole("button", { name: "Load anyway", exact: true })).toBeVisible();
    await expect(pane.getByTestId("file-preview-download")).toBeVisible();
    // The file handle refuses a capped read from the stat size, so nothing was requested.
    expect(fileReadCount(gate, "big.odp")).toBe(0);

    await pane.getByRole("button", { name: "Load anyway", exact: true }).click();
    await expect(
      pane.getByText("The expanded document is too large to preview safely."),
    ).toBeVisible({ timeout: 90_000 });
    expect(fileReadCount(gate, "big.odp")).toBe(1);
    await expect(pane.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    await expect(pane.getByTestId("file-preview-download")).toBeVisible();
  });

  test("a damaged ODP keeps Download, and Download saves the file", async ({
    page,
    withWorkspace,
  }) => {
    // NUL and bytes that are not valid UTF-8, so a text round trip in the download path would fail.
    const bytes = new Uint8Array([
      0x00, 0xff, 0x6e, 0x6f, 0x74, 0x20, 0x7a, 0x69, 0x70, 0xc3, 0x80, 0xfe,
    ]);
    await openOdp(page, withWorkspace, "broken.odp", bytes);

    const pane = filePane(page);
    await expect(pane.getByText("This is not a readable ZIP archive.")).toBeVisible({
      timeout: 60_000,
    });
    await expect(pane.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    const downloaded = page.waitForEvent("download");
    await pane.getByTestId("file-preview-download").click();
    const download = await downloaded;
    expect(download.suggestedFilename()).toBe("broken.odp");
    const savedPath = await download.path();
    expect(new Uint8Array(await readFile(savedPath))).toEqual(bytes);
  });
});
