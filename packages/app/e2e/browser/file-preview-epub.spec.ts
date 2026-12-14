// Ported from t3code (MIT), scripts/scenarios/epub-narration-reports-playback-error.e2e.ts @ 5769aab5. See ../../src/file-panels/preview/LICENSE.t3code
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { oversizedBook, readAlongBook, threeChapterBook } from "../support/helpers/epub-fixtures";
import { fileReadCount, openWorkspaceFile } from "../support/helpers/file-explorer";
import type { WithWorkspace } from "../support/helpers/with-workspace";

// Up to 3 file tabs stay mounted and hidden, so every query goes through the visible file pane.
function filePane(page: Page) {
  return page.getByTestId("workspace-file-pane").filter({ visible: true });
}

async function openEpub(
  page: Page,
  withWorkspace: WithWorkspace,
  name: string,
  content: Uint8Array,
) {
  const gate = await installDaemonWebSocketGate(page);
  const workspace = await withWorkspace({ prefix: "file-preview-epub-" });
  const file = path.join(workspace.repoPath, name);
  await writeFile(file, content);
  await workspace.navigateTo();
  await openWorkspaceFile(page, name);
  return { gate, file };
}

test.describe("EPUB preview", () => {
  // The first document preview loads its worker.
  test.setTimeout(120_000);

  test("an undecodable narration file is reported and Read aloud stays", async ({
    page,
    withWorkspace,
  }) => {
    await openEpub(
      page,
      withWorkspace,
      "read-along-undecodable.epub",
      await readAlongBook({
        audio: "undecodable",
      }),
    );

    const pane = filePane(page);
    // Cold dev servers can reload while optimizing the EPUB worker.
    const read = pane.getByRole("button", { name: "Read aloud", exact: true });
    await expect(read).toBeVisible({ timeout: 120_000 });
    // A trusted click, so the real `play()` call rejects only because the data does not decode.
    await read.click();
    await expect(pane.getByText("Could not play narration.")).toBeVisible();
    await expect(read).toBeVisible();
  });

  test("opens an EPUB through the daemon and reloads it after a disk change", async ({
    page,
    withWorkspace,
  }) => {
    const { gate, file } = await openEpub(
      page,
      withWorkspace,
      "book.epub",
      await threeChapterBook(),
    );

    const pane = filePane(page);
    await expect(pane.getByText("Chapter 1 of 3", { exact: false })).toBeVisible({
      timeout: 60_000,
    });
    await expect(pane.frameLocator("iframe").getByText("Chapter one text")).toBeVisible();
    expect(fileReadCount(gate, "book.epub")).toBe(1);

    // The watcher reloads the file through the same bounded read.
    await writeFile(file, await threeChapterBook("Revised text"));
    await expect(pane.frameLocator("iframe").getByText("Revised text")).toBeVisible({
      timeout: 60_000,
    });
  });

  test("a trusted click on an external link opens it outside the app", async ({
    page,
    withWorkspace,
  }) => {
    await openEpub(page, withWorkspace, "book.epub", await threeChapterBook());

    const pane = filePane(page);
    await expect(pane.frameLocator("iframe").getByText("Chapter one text")).toBeVisible({
      timeout: 60_000,
    });
    // The destination is served locally, so the test does not depend on the network.
    await page
      .context()
      .route("https://example.com/epub-link", (route) =>
        route.fulfill({ status: 200, contentType: "text/html", body: "<p>Linked site</p>" }),
      );
    const popup = page.waitForEvent("popup");
    await pane.frameLocator("iframe").getByRole("link", { name: "Site" }).click();
    expect((await popup).url()).toBe("https://example.com/epub-link");
    await expect(pane.getByText("Chapter 1 of 3", { exact: false })).toBeVisible();
  });

  test("a book over 50 MiB waits for Load anyway", async ({ page, withWorkspace }) => {
    const { gate } = await openEpub(page, withWorkspace, "big.epub", await oversizedBook());

    const pane = filePane(page);
    await expect(pane.getByText("This file is too large to preview")).toBeVisible({
      timeout: 60_000,
    });
    await expect(pane.getByText(/^5\d\.\d MB$/)).toBeVisible();
    await expect(pane.getByRole("button", { name: "Load anyway", exact: true })).toBeVisible();
    await expect(pane.getByTestId("file-preview-download")).toBeVisible();
    // The file handle refuses a capped read from the stat size on current hosts, so nothing was requested.
    expect(fileReadCount(gate, "big.epub")).toBe(0);

    await pane.getByRole("button", { name: "Load anyway", exact: true }).click();
    await expect(
      pane.getByText("The expanded document is too large to preview safely."),
    ).toBeVisible({ timeout: 90_000 });
    expect(fileReadCount(gate, "big.epub")).toBe(1);
    await expect(pane.getByRole("button", { name: "Try again", exact: true })).toBeVisible();
    await expect(pane.getByTestId("file-preview-download")).toBeVisible();
  });
});
