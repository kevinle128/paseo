// Ported from t3code (MIT), scripts/scenarios/rtf-*.e2e.ts (five RTF scenarios) @ 5769aab5. See ../../src/file-panels/preview/LICENSE.t3code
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

// The first document preview loads its worker.
const COLD_WORKER_TIMEOUT = 30_000;

// Up to 3 file tabs stay mounted and hidden, so every query goes through the visible file pane.
function filePane(page: Page) {
  return page.getByTestId("workspace-file-pane").filter({ visible: true });
}

function documentBody(page: Page, name: string) {
  return filePane(page).frameLocator(`iframe[title^="${name}"]`).locator("body");
}

async function selectFileView(page: Page, view: "Preview" | "Source"): Promise<void> {
  const option = filePane(page).getByTestId("file-panel-bar").getByRole("button", {
    name: view,
    exact: true,
  });
  await option.click();
  await expect(option).toHaveAttribute("aria-selected", "true");
}

async function openRtf(
  page: Page,
  withWorkspace: WithWorkspace,
  name: string,
  content: string,
): Promise<void> {
  const workspace = await withWorkspace({ prefix: "file-preview-rtf-" });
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

const CHAPTERS_RTF = String.raw`{\rtf1\ansi\pard\pagebb Chapter one\par
Chapter two\par
Chapter three\par
\pard Closing note\par}`;

// A Simplified Chinese RTF saved with the GB18030 code page (\ansicpg54936). A plain string, not
// String.raw: a transform can cook a raw `′` into one character.
const GB18030_RTF =
  "{\\rtf1\\ansi\\ansicpg54936 Quarterly notes: \\'d6\\'d0\\'ce\\'c4 \\'95\\'32\\'82\\'36 \\'82\\'35\\'8f\\'33 \\uc2\\u20320\\'c4\\'e3 done\\par}";

// Java's RTFEditorKit writing "Account<em space>Name<en space>Jean<nonbreaking hyphen>Luc".
const JDK_RTF = String.raw`{\rtf1\ansi
{\fonttbl\f0\fnil Monospaced;}

Account\emspace Name\enspace Jean\_ Luc\par
}
`;

test("An RTF page break before applies to following paragraphs until reset", async ({
  page,
  withWorkspace,
}) => {
  await openRtf(page, withWorkspace, "chapters.rtf", CHAPTERS_RTF);

  await expect(documentBody(page, "chapters.rtf")).toHaveText("Chapter one", {
    useInnerText: true,
    timeout: COLD_WORKER_TIMEOUT,
  });
  await expect(filePane(page).getByTestId("paged-document-position")).toHaveText("Page 1 of 3");
  await filePane(page).getByRole("button", { name: "Next page", exact: true }).click();
  await expect(documentBody(page, "chapters.rtf")).toHaveText("Chapter two", {
    useInnerText: true,
  });
  await filePane(page).getByRole("button", { name: "Next page", exact: true }).click();
  await expect(documentBody(page, "chapters.rtf")).toHaveText("Chapter three Closing note", {
    useInnerText: true,
  });
});

test("An empty RTF formatting group does not start another page", async ({
  page,
  withWorkspace,
}) => {
  await openRtf(
    page,
    withWorkspace,
    "outline.rtf",
    String.raw`{\rtf1\ansi\pard Introduction\par
{\pagebb}Chapter opening\par
Closing note\par}`,
  );

  await expect(documentBody(page, "outline.rtf")).toHaveText(
    "Introduction Chapter opening Closing note",
    { useInnerText: true, timeout: COLD_WORKER_TIMEOUT },
  );
});

test("An RTF page break stays inside the paragraph formatting group", async ({
  page,
  withWorkspace,
}) => {
  await openRtf(
    page,
    withWorkspace,
    "grouped.rtf",
    String.raw`{\rtf1\ansi\pard Introduction\par
{\pagebb Chapter opening\par}
Closing note\par}`,
  );

  await expect(documentBody(page, "grouped.rtf")).toHaveText("Introduction", {
    useInnerText: true,
    timeout: COLD_WORKER_TIMEOUT,
  });
  await filePane(page).getByRole("button", { name: "Next page", exact: true }).click();
  await expect(documentBody(page, "grouped.rtf")).toHaveText("Chapter opening Closing note", {
    useInnerText: true,
  });
});

test("An RTF preview decodes text saved with the GB18030 code page", async ({
  page,
  withWorkspace,
}) => {
  await openRtf(page, withWorkspace, "notes.rtf", GB18030_RTF);

  // List form treats a missing frame as zero matches instead of a missing locator.
  await expect(documentBody(page, "notes.rtf")).toHaveText(
    ["Quarterly notes: 中文 𠀀 龦 你 done"],
    { useInnerText: true, timeout: COLD_WORKER_TIMEOUT },
  );
});

test("An RTF preview keeps the spaces and hyphens written as named control words", async ({
  page,
  withWorkspace,
}) => {
  await openRtf(page, withWorkspace, "contacts.rtf", JDK_RTF);

  await expect(filePane(page).getByText("1 page", { exact: false })).toBeVisible({
    timeout: COLD_WORKER_TIMEOUT,
  });
  await expect(documentBody(page, "contacts.rtf")).toHaveText("Account Name Jean\u{2011} Luc", {
    useInnerText: true,
  });
});

test("Preview and Source show the same RTF", async ({ page, withWorkspace }) => {
  await openRtf(page, withWorkspace, "chapters.rtf", CHAPTERS_RTF);
  await expect(filePane(page).getByTestId("paged-document-position")).toHaveText("Page 1 of 3", {
    timeout: COLD_WORKER_TIMEOUT,
  });

  await selectFileView(page, "Source");
  await expect(filePane(page).getByTestId("file-source-editor")).toContainText(
    String.raw`\pagebb Chapter one`,
  );
  await expect(filePane(page).locator("iframe").filter({ visible: true })).toHaveCount(0);

  await selectFileView(page, "Preview");
  await expect(filePane(page).getByTestId("paged-document-position")).toHaveText("Page 1 of 3");
  await expect(documentBody(page, "chapters.rtf")).toHaveText("Chapter one", {
    useInnerText: true,
  });
});

test("A field link shows its text and no link", async ({ page, withWorkspace }) => {
  await openRtf(
    page,
    withWorkspace,
    "links.rtf",
    String.raw`{\rtf1\ansi See {\field{\*\fldinst HYPERLINK "https://example.com"}{\fldrslt the docs}} now.\par}`,
  );

  await expect(documentBody(page, "links.rtf")).toHaveText("See the docs now.", {
    useInnerText: true,
    timeout: COLD_WORKER_TIMEOUT,
  });
  await expect(filePane(page).frameLocator('iframe[title^="links.rtf"]').locator("a")).toHaveCount(
    0,
  );
  await expect(documentBody(page, "links.rtf")).not.toContainText("https:");
});

test("An RTF over 8 MiB asks before it reads", async ({ page, withWorkspace }) => {
  test.setTimeout(120_000);
  const gate = await installDaemonWebSocketGate(page);
  // 8 MiB and 55 bytes: the skipped destination keeps the output to one short page.
  await openRtf(
    page,
    withWorkspace,
    "big.rtf",
    String.raw`{\rtf1\ansi Visible after Load anyway\par{\*\padding ` +
      "x".repeat(8 * 1024 * 1024) +
      "}}",
  );

  const pane = filePane(page);
  await expect(pane.getByText("This file is too large to preview")).toBeVisible();
  await expect(pane.getByText("8.0 MB")).toBeVisible();
  await expect(pane.getByRole("button", { name: "Load anyway" })).toBeVisible();
  await expect(pane.getByTestId("file-preview-download")).toBeVisible();
  await expect(pane.locator("iframe")).toHaveCount(0);
  expect(fileReadCount(gate, "big.rtf")).toBe(0);

  await pane.getByRole("button", { name: "Load anyway" }).click();

  await expect(documentBody(page, "big.rtf")).toHaveText("Visible after Load anyway", {
    useInnerText: true,
    timeout: 60_000,
  });
  expect(fileReadCount(gate, "big.rtf")).toBe(1);
});

test("A damaged RTF says so and Source still works", async ({ page, withWorkspace }) => {
  await openRtf(page, withWorkspace, "broken.rtf", String.raw`{\rtf1 unclosed`);

  const pane = filePane(page);
  await expect(pane.getByText("This rich text document is damaged")).toBeVisible({
    timeout: COLD_WORKER_TIMEOUT,
  });
  await expect(pane.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(pane.getByTestId("file-preview-download")).toBeVisible();

  await selectFileView(page, "Source");
  await expect(pane.getByTestId("file-source-editor")).toContainText(String.raw`{\rtf1 unclosed`);
});
