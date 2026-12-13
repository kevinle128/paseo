// Ported from t3code (MIT), apps/web/src/components/files/AttachmentFilePreview.browser.test.tsx @ 5769aab5. See ../../src/file-panels/preview/LICENSE.t3code
import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import {
  closeDiagramFullscreen,
  expectFullscreenDiagram,
  expectFullscreenDiagramClosed,
} from "../support/helpers/diagram";
import { openFileExplorer, openFileFromExplorer } from "../support/helpers/file-explorer";

const DIAGRAM = "flowchart LR\n  Start --> Ship\n";

/** Up to 3 file tabs stay mounted with `display: none`, so every locator starts at the visible one. */
function filePane(page: Page) {
  return page.getByTestId("workspace-file-pane").filter({ visible: true });
}

function fileDiagram(pane: Locator) {
  const viewport = pane.getByTestId("mermaid-file-viewport");
  return { viewport, svg: viewport.locator("iframe").contentFrame().locator("#diagram svg") };
}

async function openFile(
  page: Page,
  workspace: { repoPath: string; navigateTo: () => Promise<void> },
  name: string,
  content: string,
): Promise<Locator> {
  await writeFile(path.join(workspace.repoPath, name), content);
  await workspace.navigateTo();
  await openFileExplorer(page);
  await openFileFromExplorer(page, name);
  const pane = filePane(page);
  await expect(pane).toBeVisible({ timeout: 30_000 });
  return pane;
}

test("renders a .mmd file, opens fullscreen, and switches to Source and back", async ({
  page,
  withWorkspace,
}) => {
  const workspace = await withWorkspace({ prefix: "file-preview-mermaid-" });
  const pane = await openFile(page, workspace, "diagram.mmd", DIAGRAM);
  const { svg } = fileDiagram(pane);

  await expect(svg).toBeVisible({ timeout: 30_000 });
  await expect(svg).toContainText("Start");
  await expect(svg).toContainText("Ship");
  await expect(pane.getByTestId("file-mode-preview")).toHaveAttribute("aria-selected", "true");

  await page.mouse.move(0, 0);
  await pane.getByTestId("mermaid-file-viewport-canvas").hover();
  await pane.getByTestId("mermaid-file-fullscreen").click();
  await expectFullscreenDiagram(page, ["Start", "Ship"]);
  await closeDiagramFullscreen(page);
  await expectFullscreenDiagramClosed(page);

  await pane.getByTestId("file-mode-source").click();
  await expect(pane.getByText("Start --> Ship")).toBeVisible();

  await pane.getByTestId("file-mode-preview").click();
  await expect(svg).toBeVisible({ timeout: 30_000 });
  await expect(svg).toContainText("Ship");
  await expect(pane.getByTestId("mermaid-file-failure")).toHaveCount(0);
  await expect(pane.getByTestId("mermaid-file-refused")).toHaveCount(0);
});

test("refuses a .mermaid file with markup, offers Download, and shows its text in Source", async ({
  page,
  withWorkspace,
}) => {
  let attackerRequests = 0;
  await page.route("**/attacker.invalid/**", async (route) => {
    attackerRequests += 1;
    await route.abort();
  });
  const workspace = await withWorkspace({ prefix: "file-preview-mermaid-refused-" });
  const pane = await openFile(
    page,
    workspace,
    "unsafe.mermaid",
    'flowchart LR\n  A["<img src=https://attacker.invalid/pixel.png>"]\n',
  );

  const refused = pane.getByTestId("mermaid-file-refused");
  await expect(refused).toBeVisible({ timeout: 30_000 });
  await expect(refused).toContainText("Open Source to inspect it safely");
  await expect(pane.getByTestId("mermaid-file-viewport")).toHaveCount(0);
  expect(attackerRequests).toBe(0);

  const downloaded = page.waitForEvent("download");
  await refused.getByRole("button", { name: "Download", exact: true }).click();
  expect((await downloaded).suggestedFilename()).toBe("unsafe.mermaid");

  await pane.getByTestId("file-mode-source").click();
  await expect(pane.getByText("attacker.invalid")).toBeVisible();
});

test("shows the failure for invalid syntax with Download and keeps the text in Source", async ({
  page,
  withWorkspace,
}) => {
  const workspace = await withWorkspace({ prefix: "file-preview-mermaid-broken-" });
  const pane = await openFile(page, workspace, "broken.mmd", "not a mermaid diagram\n");

  const failure = pane.getByTestId("mermaid-file-failure");
  await expect(failure).toBeVisible({ timeout: 30_000 });
  await expect(failure).toContainText("The diagram could not be rendered");
  await expect(pane.getByTestId("mermaid-file-failure-action")).toHaveText("Try again");
  await expect(failure.getByRole("button", { name: "Download", exact: true })).toBeVisible();

  const downloaded = page.waitForEvent("download");
  await failure.getByRole("button", { name: "Download", exact: true }).click();
  expect((await downloaded).suggestedFilename()).toBe("broken.mmd");

  await pane.getByTestId("file-mode-source").click();
  await expect(pane.getByText("not a mermaid diagram")).toBeVisible();
});

test("a blocked runtime shows Try again, and Try again mounts a new frame that renders", async ({
  page,
  withWorkspace,
}) => {
  test.setTimeout(120_000);
  let reachable = false;
  let blocked = 0;
  let loaded = 0;
  await page.route(/html\.gen/, async (route) => {
    if (reachable) {
      loaded += 1;
      await route.continue();
      return;
    }
    blocked += 1;
    await route.abort("connectionrefused");
  });
  const workspace = await withWorkspace({ prefix: "file-preview-mermaid-blocked-" });
  const pane = await openFile(page, workspace, "diagram.mmd", DIAGRAM);

  const failure = pane.getByTestId("mermaid-file-failure");
  await expect(failure).toBeVisible({ timeout: 30_000 });
  await expect(pane.getByTestId("mermaid-file-failure-action")).toHaveText("Try again");
  await expect(failure.getByRole("button", { name: "Download", exact: true })).toBeVisible();
  expect(blocked).toBeGreaterThan(0);
  await expect(pane.locator("iframe")).toHaveCount(0);

  reachable = true;
  await pane.getByTestId("mermaid-file-failure-action").click();
  const { viewport, svg } = fileDiagram(pane);
  await expect(viewport.locator("iframe")).toHaveCount(1, { timeout: 30_000 });
  await expect(svg).toBeVisible({ timeout: 30_000 });
  await expect(svg).toContainText("Start");
  expect(loaded).toBeGreaterThan(0);
  await expect(pane.getByTestId("mermaid-file-failure")).toHaveCount(0);
});

test("limits a .mmd file past 1 MiB to its first 1 MB", async ({ page, withWorkspace }) => {
  test.setTimeout(120_000);
  const head = DIAGRAM;
  const tail = "%% END-OF-FILE\n";
  const padding = "%% pad\n".repeat(
    Math.ceil((1_048_600 - Buffer.byteLength(head) - Buffer.byteLength(tail)) / "%% pad\n".length),
  );
  const content = `${head}${padding}${tail}`;
  const size = new Intl.NumberFormat("en").format(Buffer.byteLength(content));
  const workspace = await withWorkspace({ prefix: "file-preview-mermaid-large-" });
  const pane = await openFile(page, workspace, "large.mmd", content);

  const limited = pane.getByTestId("mermaid-file-limited");
  await expect(limited).toBeVisible({ timeout: 30_000 });
  await expect(limited).toContainText(`Preview limited to the first 1 MB of a ${size} byte file.`);
  const tooLong = pane.getByTestId("mermaid-file-too-long");
  await expect(tooLong).toBeVisible();
  await expect(tooLong.getByRole("button", { name: "Download", exact: true })).toBeVisible();
  await expect(pane.getByRole("button", { name: "Load anyway" })).toHaveCount(0);
  await expect(pane.getByTestId("mermaid-file-viewport")).toHaveCount(0);

  await pane.getByTestId("file-mode-source").click();
  const source = pane.getByTestId("file-source-editor");
  const lastLine = source.locator(".cm-line", { hasText: "END-OF-FILE" });
  await expect(async () => {
    await source.locator(".cm-scroller").evaluate((scroller) => {
      scroller.scrollTop = scroller.scrollHeight;
    });
    await expect(lastLine).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
});
