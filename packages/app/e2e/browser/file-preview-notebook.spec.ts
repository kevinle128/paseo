// Ported from t3code (MIT), scripts/scenarios/notebook-*.e2e.ts @ 5769aab5. See ../../src/file-panels/preview/LICENSE.t3code
// The first seven tests come from the t3code scenario files; the rest are Paseo cases.
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import {
  expectFileTabOpen,
  openFileExplorer,
  openFileFromExplorer,
} from "../support/helpers/file-explorer";
import type { WithWorkspace } from "../support/helpers/with-workspace";

// The first notebook preview loads its worker.
const COLD_WORKER_TIMEOUT = 60_000;

// Up to 3 file tabs stay mounted and hidden, so every query goes through the visible file pane.
function filePane(page: Page) {
  return page.getByTestId("workspace-file-pane").filter({ visible: true });
}

function viewport(page: Page) {
  return filePane(page).getByTestId("notebook-preview-viewport");
}

function outputFrameText(page: Page, key: string) {
  return filePane(page)
    .locator(`[data-notebook-output="${key}"] iframe`)
    .contentFrame()
    .locator("body");
}

async function selectFileView(page: Page, view: "Preview" | "Source"): Promise<void> {
  const option = filePane(page).getByTestId("file-panel-bar").getByRole("button", {
    name: view,
    exact: true,
  });
  await option.click();
  await expect(option).toHaveAttribute("aria-selected", "true");
}

async function openNotebook(
  page: Page,
  withWorkspace: WithWorkspace,
  name: string,
  notebook: unknown,
): Promise<void> {
  const workspace = await withWorkspace({ prefix: "file-preview-notebook-" });
  const content = typeof notebook === "string" ? notebook : JSON.stringify(notebook);
  await writeFile(path.join(workspace.repoPath, name), content, "utf8");
  await workspace.navigateTo();
  await openFileExplorer(page);
  await openFileFromExplorer(page, name);
  await expectFileTabOpen(page, name);
}

/** How many times the app has read the file's contents from the daemon. */
function fileReadCount(
  gate: Awaited<ReturnType<typeof installDaemonWebSocketGate>>,
  fileName: string,
): number {
  return gate
    .getClientRequests("file_explorer_request")
    .filter((request) => request.mode === "file" && String(request.path).endsWith(fileName)).length;
}

interface TestCell {
  id: string;
  cell_type: "code" | "markdown";
  source: string[];
  metadata: Record<string, unknown>;
  execution_count?: number | null;
  outputs?: unknown[];
}

function notebookOf(cells: TestCell[], metadata: Record<string, unknown> = python) {
  return { nbformat: 4, nbformat_minor: 5, metadata, cells };
}

const python = { language_info: { name: "python" } };

function codeCell(source: string[], outputs: unknown[], id = "cell"): TestCell {
  return {
    id,
    cell_type: "code",
    source,
    metadata: {},
    execution_count: 1,
    outputs,
  };
}

const savedResults = Array.from({ length: 17 }, (_, index) => `Saved result ${index + 1}`);
const htmlOutputs = savedResults.map((result) => ({
  output_type: "display_data",
  metadata: {},
  data: { "text/html": `<span>${result}</span>` },
}));

/** Reads, for each notebook output, the text of its frame while it is fully inside the viewport. */
function visibleOutputTexts(root: HTMLElement): string[] {
  const bounds = root.getBoundingClientRect();
  return Array.from(root.querySelectorAll("[data-notebook-output]"), (output) => {
    const row = output.getBoundingClientRect();
    if (row.top < bounds.top || row.bottom > bounds.bottom) return "Output is offscreen";
    return (
      output.querySelector("iframe")?.contentDocument?.body?.textContent?.trim() ||
      "Output is in view but blank"
    );
  });
}

function distinctColors(spans: Element[]): number {
  return new Set(spans.map((span) => getComputedStyle(span).color)).size;
}

/** Resizes the window so the viewport is `extra` pixels tall, from its current chrome. */
async function growViewport(page: Page, extra: number): Promise<void> {
  const chrome = await viewport(page).evaluate((root) => window.innerHeight - root.clientHeight);
  await page.setViewportSize({ width: 1440, height: chrome + extra });
}

test("All saved notebook outputs render when they fit in a tall preview", async ({
  page,
  withWorkspace,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 1080 });
  await openNotebook(
    page,
    withWorkspace,
    "results.ipynb",
    notebookOf([
      codeCell(
        [],
        [
          { output_type: "stream", name: "stdout", text: Array(12).fill("Processing").join("\n") },
          ...htmlOutputs,
        ],
      ),
    ]),
  );
  await filePane(page)
    .locator('[data-notebook-output="0-17"]')
    .waitFor({ state: "attached", timeout: 120_000 });

  // The stream puts the final result below the fold until the user scrolls.
  await growViewport(page, 1070);
  await filePane(page).locator('[data-notebook-output="0-15"] iframe').waitFor({ timeout: 30_000 });
  await viewport(page).evaluate((root) => {
    root.scrollTop = root.scrollHeight;
  });

  await expect.poll(() => viewport(page).evaluate(visibleOutputTexts)).toEqual(savedResults);
});

test("A visible saved notebook output renders when earlier outputs have scrolled above it", async ({
  page,
  withWorkspace,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 1080 });
  await openNotebook(page, withWorkspace, "results.ipynb", notebookOf([codeCell([], htmlOutputs)]));
  await filePane(page)
    .locator('[data-notebook-output="0-16"]')
    .waitFor({ state: "attached", timeout: 120_000 });

  // Leave room for the final output and fewer than sixteen preceding outputs.
  await growViewport(page, 940);
  await filePane(page).locator('[data-notebook-output="0-14"] iframe').waitFor({ timeout: 30_000 });
  await viewport(page).evaluate((root) => {
    root.scrollTop = 170;
  });

  await expect
    .poll(() =>
      viewport(page).evaluate((root) => {
        const output = root.querySelector('[data-notebook-output="0-16"]');
        if (!output) return null;
        const bounds = root.getBoundingClientRect();
        const row = output.getBoundingClientRect();
        if (row.top < bounds.top || row.bottom > bounds.bottom) return null;
        return (
          output.querySelector("iframe")?.contentDocument?.body?.textContent?.trim() ||
          "Output is in view but blank"
        );
      }),
    )
    .toBe("Saved result 17");
});

test("A notebook stream erases the old status after a tab", async ({ page, withWorkspace }) => {
  await openNotebook(
    page,
    withWorkspace,
    "results.ipynb",
    notebookOf([
      codeCell(
        [],
        [{ output_type: "stream", name: "stdout", text: "Step\twaiting\u001b[9G\u001b[Kdone" }],
        "status",
      ),
    ]),
  );

  const output = filePane(page).getByText(/^Step.*done$/);
  await expect(output).toBeVisible({ timeout: COLD_WORKER_TIMEOUT });
  expect(await output.textContent()).toMatch(/^Step\s+done$/);
});

test("A notebook stream erases the old status when the erase sequence contains NUL padding", async ({
  page,
  withWorkspace,
}) => {
  await openNotebook(
    page,
    withWorkspace,
    "results.ipynb",
    notebookOf([
      codeCell(
        [],
        [{ output_type: "stream", name: "stdout", text: "Processing…\r\u001b[2\u0000KDone" }],
        "status",
      ),
    ]),
  );

  await expect(filePane(page).locator("pre")).toHaveText("Done", { timeout: COLD_WORKER_TIMEOUT });
});

test("A saved notebook stream keeps a combining mark written at the start of a redraw", async ({
  page,
  withWorkspace,
}) => {
  await openNotebook(
    page,
    withWorkspace,
    "results.ipynb",
    notebookOf([
      codeCell(
        ["print('a\\r\\u0301\\ra done')"],
        [{ output_type: "stream", name: "stdout", text: "a\ŕ\ra done" }],
        "status",
      ),
    ]),
  );

  await expect(filePane(page).locator("pre")).toHaveText("́a done", {
    timeout: COLD_WORKER_TIMEOUT,
  });
});

test("A notebook preview shows saved display text without terminal title controls", async ({
  page,
  withWorkspace,
}) => {
  await openNotebook(
    page,
    withWorkspace,
    "analysis.ipynb",
    notebookOf([
      codeCell(
        ['display({"text/plain": "\\x1b]0;Analysis\\x07Finished"}, raw=True)'],
        [
          {
            output_type: "display_data",
            metadata: {},
            data: { "text/plain": "\u001b]0;Analysis\u0007Finished" },
          },
        ],
        "status",
      ),
    ]),
  );

  await expect(
    filePane(page).locator("pre").filter({ hasText: "Finished", hasNotText: "display(" }).last(),
  ).toHaveText("Finished", { timeout: COLD_WORKER_TIMEOUT });
});

test("A notebook with a Julia kernelspec labels its code cells Julia", async ({
  page,
  withWorkspace,
}) => {
  await openNotebook(
    page,
    withWorkspace,
    "calculations.ipynb",
    notebookOf(
      [
        {
          id: "total",
          cell_type: "code",
          source: ["sum(1:10)"],
          metadata: {},
          execution_count: null,
          outputs: [],
        },
      ],
      { kernelspec: { name: "julia-1.11", display_name: "Julia 1.11" } },
    ),
  );

  // No token colour check: Paseo has no Julia grammar, so the code shows as plain text.
  const cell = filePane(page).getByRole("region", { name: "Cell 1" });
  await expect(cell.getByText(/^julia · 1$/i)).toBeVisible({ timeout: COLD_WORKER_TIMEOUT });
  await expect(cell).toContainText("sum(1:10)");
});

test("Preview and Source show the same notebook", async ({ page, withWorkspace }) => {
  await openNotebook(
    page,
    withWorkspace,
    "report.ipynb",
    notebookOf([
      { id: "head", cell_type: "markdown", source: ["# Results"], metadata: {} },
      codeCell(["print(42)"], []),
    ]),
  );
  const pane = filePane(page);

  await expect(pane.getByText("Results", { exact: true })).toBeVisible({
    timeout: COLD_WORKER_TIMEOUT,
  });
  await expect(pane.getByTestId("file-preview-mode")).toBeVisible();
  await expect
    .poll(() =>
      pane.getByTestId("notebook-cell-source").locator("span").evaluateAll(distinctColors),
    )
    .toBeGreaterThan(1);

  await selectFileView(page, "Source");
  await expect(pane.getByTestId("file-source-editor")).toContainText("cell_type");
  await expect(pane.getByText("Results", { exact: true })).toBeHidden();

  await selectFileView(page, "Preview");
  await expect(pane.getByText("Results", { exact: true })).toBeVisible();
});

test("A Markdown cell does not link or load", async ({ page, withWorkspace }) => {
  const requested: string[] = [];
  page.on("request", (request) => requested.push(request.url()));
  await openNotebook(
    page,
    withWorkspace,
    "links.ipynb",
    notebookOf([
      {
        id: "links",
        cell_type: "markdown",
        source: ["[docs](https://example.invalid) ![pic](https://example.invalid/p.png)"],
        metadata: {},
      },
    ]),
  );

  const cell = filePane(page).getByRole("region", { name: "Cell 1" });
  await expect(cell).toContainText("docs pic", { timeout: COLD_WORKER_TIMEOUT });
  await expect(cell.locator("a")).toHaveCount(0);
  await expect(cell.locator("img")).toHaveCount(0);
  expect(requested.filter((url) => url.includes("example.invalid"))).toEqual([]);
});

test("An HTML output runs no script", async ({ page, withWorkspace }) => {
  await openNotebook(
    page,
    withWorkspace,
    "html.ipynb",
    notebookOf([
      codeCell(
        [],
        [
          {
            output_type: "display_data",
            metadata: {},
            data: {
              "text/html":
                '<p id="t">static</p><script>document.getElementById("t").textContent="ran"</script>',
            },
          },
        ],
      ),
    ]),
  );

  await expect(outputFrameText(page, "0-0")).toHaveText("static", {
    timeout: COLD_WORKER_TIMEOUT,
  });
  await expect(filePane(page).locator('[data-notebook-output="0-0"] iframe')).toHaveAttribute(
    "sandbox",
    "allow-same-origin",
  );
});

test("A notebook over 8 MiB asks before it loads", async ({ page, withWorkspace }) => {
  test.setTimeout(180_000);
  const gate = await installDaemonWebSocketGate(page);
  const source = `${"x".repeat(99)}\n`.repeat(2400);
  const cells = Array.from({ length: 40 }, (_, index) => codeCell([source], [], `cell-${index}`));
  await openNotebook(page, withWorkspace, "big.ipynb", notebookOf(cells));
  const pane = filePane(page);

  await expect(pane.getByText("This file is too large to preview")).toBeVisible();
  await expect(pane.getByRole("button", { name: "Load anyway" })).toBeVisible();
  await expect(pane.getByTestId("file-preview-download")).toBeVisible();
  await expect(pane.getByTestId("file-preview-mode")).toBeHidden();
  expect(fileReadCount(gate, "big.ipynb")).toBe(0);

  await pane.getByRole("button", { name: "Load anyway" }).click();

  await expect(pane.getByText(/^40 cells · python ·/)).toBeVisible({ timeout: 120_000 });
  expect(fileReadCount(gate, "big.ipynb")).toBe(1);

  await selectFileView(page, "Source");
  await expect(pane.getByTestId("file-source-editor")).toContainText("cell_type");
  expect(fileReadCount(gate, "big.ipynb")).toBe(1);

  await selectFileView(page, "Preview");
  await expect(pane.getByText(/^40 cells · python ·/)).toBeVisible();
  await expect(pane.getByText("This file is too large to preview")).toBeHidden();
});

test("An unsupported notebook explains itself and Source still works", async ({
  page,
  withWorkspace,
}) => {
  await openNotebook(page, withWorkspace, "old.ipynb", '{"nbformat":3,"cells":[]}');
  const pane = filePane(page);

  await expect(
    pane.getByText("Preview supports version 4 notebooks with up to 500 cells."),
  ).toBeVisible({ timeout: COLD_WORKER_TIMEOUT });
  await expect(pane.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(pane.getByTestId("file-preview-download")).toBeVisible();

  await selectFileView(page, "Source");
  await expect(pane.getByTestId("file-source-editor")).toContainText('"nbformat":3');
});

test("A notebook with broken JSON shows the parser failure", async ({ page, withWorkspace }) => {
  await openNotebook(page, withWorkspace, "bad.ipynb", '{"nbformat":4,');
  const pane = filePane(page);

  await expect(pane.getByTestId("file-preview-failure")).toBeVisible({
    timeout: COLD_WORKER_TIMEOUT,
  });
  await expect(pane.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(pane.getByTestId("file-preview-download")).toBeVisible();

  await selectFileView(page, "Source");
  await expect(pane.getByTestId("file-source-editor")).toContainText('{"nbformat":4,');
});
