import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { photoHeicBytes } from "@/file-panels/preview/image/test-photo-heic";
import { buildGrayTiff } from "@/file-panels/preview/image/testing";
import { expect, test, type Page } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { fileReadCount, openWorkspaceFile } from "../support/helpers/file-explorer";

const FIXTURES = path.resolve(__dirname, "../fixtures/images");

// A 4x4 red PNG, the picture the pixel.* fixtures hold.
const PIXEL_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAEAQMAAACTPww9AAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGUExURf8AAP///0EdNBEAAAABYktHRAH/Ai3eAAAAB3RJTUUH6gwNCBohvsYcpQAAACV0RVh0ZGF0ZTpjcmVhdGUAMjAyNi0xMi0xM1QwODoyNjozMyswMDowMHHGeeEAAAAldEVYdGRhdGU6bW9kaWZ5ADIwMjYtMTItMTNUMDg6MjY6MzMrMDA6MDAAm8FdAAAAKHRFWHRkYXRlOnRpbWVzdGFtcAAyMDI2LTEyLTEzVDA4OjI2OjMzKzAwOjAwV47gggAAAAtJREFUCNdjYIAAAAAIAAEvIN0xAAAAAElFTkSuQmCC";

/** A fixed byte pattern that no image decoder accepts. */
function noiseBytes(): Buffer {
  const bytes = Buffer.alloc(64);
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = (index * 37 + 11) % 256;
  return bytes;
}

/** Only the visible file pane: an inactive tab stays mounted and hidden. */
function filePane(page: Page) {
  return page.getByTestId("workspace-file-pane").filter({ visible: true });
}

// The first HEIC or TIFF of a page load starts the engine host and a worker, and a HEIC also loads the
// 3 MB decoder and its WebAssembly, so the first drawn image can take longer than the default.
const FIRST_DRAW_TIMEOUT = 60_000;

async function naturalWidth(page: Page): Promise<number> {
  return filePane(page)
    .locator("img")
    .evaluate((image: HTMLImageElement) => image.naturalWidth);
}

test.describe("Image preview formats", () => {
  test.setTimeout(120_000);

  test("opens bmp, ico, jfif, avif, heic, heif, tif and tiff in the image viewer", async ({
    page,
    withWorkspace,
  }, testInfo) => {
    const workspace = await withWorkspace({ prefix: "file-preview-image-" });
    const drawn: Array<{ name: string; width: number }> = [
      { name: "pixel.bmp", width: 4 },
      { name: "pixel.ico", width: 4 },
      { name: "pixel.jfif", width: 4 },
      { name: "pixel.avif", width: 4 },
      { name: "photo.heic", width: 128 },
      { name: "photo.heif", width: 128 },
      { name: "scan.tiff", width: 8 },
      { name: "scan.tif", width: 8 },
    ];
    for (const { name } of drawn.slice(0, 4)) {
      await writeFile(
        path.join(workspace.repoPath, name),
        await readFile(path.join(FIXTURES, name)),
      );
    }
    for (const name of ["photo.heic", "photo.heif"]) {
      await writeFile(path.join(workspace.repoPath, name), photoHeicBytes());
    }
    for (const name of ["scan.tiff", "scan.tif"]) {
      await writeFile(path.join(workspace.repoPath, name), buildGrayTiff(8, 6));
    }
    await workspace.navigateTo();

    for (const { name, width } of drawn) {
      await openWorkspaceFile(page, name);
      const pane = filePane(page);
      await expect(pane.getByTestId("image-file-preview-canvas")).toBeVisible({
        timeout: FIRST_DRAW_TIMEOUT,
      });
      await expect
        .poll(() => naturalWidth(page), { message: name, timeout: FIRST_DRAW_TIMEOUT })
        .toBe(width);
      await pane.screenshot({ path: testInfo.outputPath(`${name}.png`) });
    }
  });

  test("shows too large for a big TIFF and decodes it after Load anyway", async ({
    page,
    withWorkspace,
  }) => {
    const gate = await installDaemonWebSocketGate(page);
    const workspace = await withWorkspace({ prefix: "file-preview-image-" });
    // The file is past the 50 MiB cap, and the picture stays small: 800x600 gray is far under the
    // decoder's pixel limit.
    await writeFile(
      path.join(workspace.repoPath, "big.tiff"),
      buildGrayTiff(800, 600, { padTo: 51 * 1024 * 1024 }),
    );
    await workspace.navigateTo();
    await openWorkspaceFile(page, "big.tiff");

    const pane = filePane(page);
    await expect(pane.getByTestId("file-preview-failure")).toContainText(
      "This file is too large to preview",
      { timeout: 60_000 },
    );
    await expect(pane.getByText(/^5\d\.\d MB$/)).toBeVisible();
    await expect(pane.getByTestId("file-preview-download")).toBeVisible();
    // The pane knows the size from the stat, so the capped read is refused before any request.
    expect(fileReadCount(gate, "big.tiff")).toBe(0);

    await pane.getByRole("button", { name: "Load anyway", exact: true }).click();

    await expect(pane.getByTestId("image-file-preview-canvas")).toBeVisible({ timeout: 90_000 });
    await expect.poll(() => naturalWidth(page), { timeout: 60_000 }).toBe(800);
    expect(fileReadCount(gate, "big.tiff")).toBe(1);
  });

  test("downloads a TIFF the viewer cannot decode", async ({ page, withWorkspace }) => {
    const workspace = await withWorkspace({ prefix: "file-preview-image-" });
    await writeFile(path.join(workspace.repoPath, "corrupt.tiff"), noiseBytes());
    await workspace.navigateTo();
    await openWorkspaceFile(page, "corrupt.tiff");

    const pane = filePane(page);
    await expect(pane.getByTestId("file-preview-failure")).toBeVisible({ timeout: 60_000 });
    const downloaded = page.waitForEvent("download");
    await pane.getByTestId("file-preview-download").click();
    expect((await downloaded).suggestedFilename()).toBe("corrupt.tiff");
  });

  test("shows Unable to load image with Download for bytes the browser cannot draw", async ({
    page,
    withWorkspace,
  }) => {
    const workspace = await withWorkspace({ prefix: "file-preview-image-" });
    await writeFile(
      path.join(workspace.repoPath, "ok.png"),
      Buffer.from(PIXEL_PNG_BASE64, "base64"),
    );
    await writeFile(path.join(workspace.repoPath, "broken.png"), noiseBytes());
    await workspace.navigateTo();

    // A valid image first: the failure below comes from the bytes, not from the harness.
    await openWorkspaceFile(page, "ok.png");
    const pane = filePane(page);
    await expect(pane.getByTestId("image-file-preview-canvas")).toBeVisible({
      timeout: FIRST_DRAW_TIMEOUT,
    });
    await expect.poll(() => naturalWidth(page), { timeout: FIRST_DRAW_TIMEOUT }).toBe(4);

    await openWorkspaceFile(page, "broken.png");
    const brokenPane = filePane(page);
    await expect(brokenPane.getByTestId("file-preview-failure")).toContainText(
      "Unable to load image",
      { timeout: 60_000 },
    );
    await expect(brokenPane.getByTestId("file-preview-download")).toBeVisible();
    await expect(brokenPane.locator("img")).toHaveCount(0);
  });
});
