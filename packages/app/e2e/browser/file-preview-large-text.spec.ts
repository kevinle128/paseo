// Ported from t3code (MIT), scripts/scenarios/preview-copy-all.e2e.ts, scripts/scenarios/large-log-keeps-reading-position-after-line-link.e2e.ts, scripts/scenarios/large-gbk-draft-attachment-previews.e2e.ts @ 5769aab5. See ../../src/file-panels/preview/LICENSE.t3code
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import {
  expectFileTabOpen,
  fileReadCount,
  openFileExplorer,
  openFileFromExplorer,
  openWorkspaceFile,
} from "../support/helpers/file-explorer";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import type { WithWorkspace } from "../support/helpers/with-workspace";

const COLD_WORKER_TIMEOUT = 120_000;
const MIB = 1024 * 1024;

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

function row(page: Page, index: number, text: string) {
  return previewRow(page, index).filter({ hasText: text });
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
  files: Record<string, string | Buffer>,
): Promise<void> {
  const workspace = await withWorkspace({ prefix: "file-preview-large-text-" });
  for (const [name, content] of Object.entries(files)) {
    if (typeof content === "string") {
      await writeFile(path.join(workspace.repoPath, name), content, "utf8");
    } else {
      await writeFile(path.join(workspace.repoPath, name), content);
    }
  }
  await workspace.navigateTo();
  await openFileExplorer(page);
}

async function openFile(page: Page, name: string): Promise<void> {
  await openFileFromExplorer(page, name);
  await expectFileTabOpen(page, name);
}

type Gate = Awaited<ReturnType<typeof installDaemonWebSocketGate>>;

function rangeReadCount(gate: Gate, fileName: string): number {
  return gate
    .getClientRequests("fs.file.read_range.request")
    .filter((request) => String(request.path).endsWith(fileName)).length;
}

/** Lines of 127 `x` plus a newline: 128 bytes each, `bytes` in total. */
function filler(bytes: number, firstLine = ""): string {
  const lines = bytes / 128;
  return firstLine
    ? `${firstLine}\n${`${"x".repeat(127)}\n`.repeat(lines - 1)}`
    : `${"x".repeat(127)}\n`.repeat(lines);
}

/** A textarea that stores the SHA-256 of what is pasted into it, without inserting the text. */
async function installPasteTarget(page: Page): Promise<void> {
  await page.evaluate(() => {
    const target = document.createElement("textarea");
    target.id = "paste-target";
    // Laying out a 64 MB paste would stall the page, so the target only hashes it.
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

function probeWrite(page: Page): Promise<"ok" | "rejected"> {
  return page.evaluate(() =>
    navigator.clipboard
      .write([new ClipboardItem({ "text/plain": new Blob(["x"], { type: "text/plain" }) })])
      .then(
        () => "ok" as const,
        () => "rejected" as const,
      ),
  );
}

test("A streamed log copies the whole file when the browser refuses an async write", async ({
  page,
  withWorkspace,
}) => {
  test.setTimeout(240_000);
  const log = `Event 1\n${`${"x".repeat(127)}\n`.repeat(530_000)}Last event`;
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await openWorkspaceFiles(page, withWorkspace, { "events.log": log });
  await installPasteTarget(page);
  await openFile(page, "events.log");
  await expect(row(page, 0, "Event 1")).toBeVisible({ timeout: COLD_WORKER_TIMEOUT });
  await viewport(page).focus();
  expect(await probeWrite(page)).toBe("ok");

  // Chromium lets a write through when it follows a fresh key press, even with the permission
  // denied, so a denied permission cannot make the page see a refusal. Reject the write itself.
  await page.evaluate(() => {
    navigator.clipboard.write = () =>
      Promise.reject(new DOMException("The request is not allowed", "NotAllowedError"));
  });
  expect(await probeWrite(page)).toBe("rejected");

  await viewport(page).focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+c");
  await expect(page.getByTestId("app-toast-message")).toHaveText(
    "File ready to copy. Press Copy again.",
    { timeout: COLD_WORKER_TIMEOUT },
  );
  await page.keyboard.press("ControlOrMeta+c");
  await page.locator("#paste-target").focus();
  await page.keyboard.press("ControlOrMeta+v");

  const expected = Array.from(createHash("sha256").update(log, "utf8").digest()).join(",");
  await expect.poll(() => pastedDigest(page), { timeout: COLD_WORKER_TIMEOUT }).toBe(expected);
});

test("A large log opened at a cited line keeps its reading position when switching file tabs", async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000);
  const entries = Array.from({ length: 6000 }, (_, index) => `Entry ${index + 1}: Log message`);
  const padding = Array.from({ length: 60_000 }, () => "Additional diagnostic context ".repeat(40));
  const session = await seedMockAgentWorkspace({
    repoPrefix: "file-preview-large-text-link-",
    title: "Large log link",
    initialPrompt: "Show the log line",
    featureValues: { mockAssistantResponse: "Open `./app.log:1000` now" },
  });
  try {
    await writeFile(path.join(session.cwd, "app.log"), [...entries, ...padding].join("\n"), "utf8");
    await writeFile(path.join(session.cwd, "notes.txt"), "Review notes", "utf8");
    await session.client.waitForFinish(session.agentId, 30_000);
    await openAgentRoute(page, session);
    // Chat links a code span only when it looks like a path. `log` is not a linked extension, so a
    // bare `app.log:1000` stays plain text and the `./` prefix is what makes it a link. The span is
    // pressable but is not exposed with the link role.
    const link = page.getByTestId("assistant-message").getByText("./app.log:1000", { exact: true });
    await expect(link).toBeVisible({ timeout: 15_000 });
    await link.click();
    await expectFileTabOpen(page, "app.log");

    await expect(row(page, 999, "Entry 1000:")).toBeVisible({ timeout: COLD_WORKER_TIMEOUT });
    await viewport(page).evaluate((element) => {
      element.scrollTop += 500 * 29;
    });
    await expect(row(page, 1499, "Entry 1500:")).toBeVisible();
    const firstVisibleLine = () =>
      viewport(page).evaluate((element) => {
        const top = element.getBoundingClientRect().top;
        for (const candidate of element.querySelectorAll<HTMLElement>("[data-preview-row]")) {
          if (candidate.getBoundingClientRect().bottom > top + 1) {
            return candidate.getAttribute("data-preview-row");
          }
        }
        return null;
      });
    const readingLine = await firstVisibleLine();
    expect(readingLine).not.toBeNull();

    await openWorkspaceFile(page, "notes.txt");
    // A file opened without a pin can be replaced by the next one; open it again then.
    const logTab = page.getByTestId("workspace-tab-file_app.log").first();
    if ((await logTab.count()) > 0) await logTab.click();
    else await openWorkspaceFile(page, "app.log");
    await expect(status(page)).toContainText(/66,000 lines ·/, { timeout: COLD_WORKER_TIMEOUT });
    try {
      await expect.poll(firstVisibleLine).toBe(readingLine);
    } finally {
      await page.screenshot({ path: testInfo.outputPath("log-position-after-switching-back.png") });
    }
  } finally {
    await session.cleanup();
  }
});

test("A large GBK CSV previews the same text as a small one", async ({ page, withWorkspace }) => {
  test.setTimeout(240_000);
  const short = Buffer.concat([
    Buffer.from("Name,Status\n"),
    Buffer.from([0xd6, 0xd0, 0xce, 0xc4]),
    Buffer.from(",Done\n"),
  ]);
  const long = Buffer.concat([short, Buffer.from(`Other,${"x".repeat(180)}\n`.repeat(6000))]);
  await openWorkspaceFiles(page, withWorkspace, { "short.csv": short, "long.csv": long });

  for (const name of ["short.csv", "long.csv"]) {
    await openFile(page, name);
    await expect(filePane(page).getByRole("cell", { name: "中文", exact: true })).toBeVisible({
      timeout: COLD_WORKER_TIMEOUT,
    });
    await expect(filePane(page).getByText("Binary preview unavailable")).toHaveCount(0);
    await selectFileView(page, "Source");
    await expect(filePane(page).getByText("中文,Done")).toBeVisible();
  }
});

test("A file over 256 MiB offers Load anyway and Download, reads nothing until asked, then shows it", async ({
  page,
  withWorkspace,
}) => {
  test.setTimeout(300_000);
  const gate = await installDaemonWebSocketGate(page);
  const size = 256 * MIB + 128;
  await openWorkspaceFiles(page, withWorkspace, { "big.log": filler(size, "Big 1") });
  await openFile(page, "big.log");

  const failure = filePane(page).getByRole("alert");
  await expect(failure).toContainText("This file is too large to preview", {
    timeout: COLD_WORKER_TIMEOUT,
  });
  await expect(failure).toContainText("256.0 MB");
  await expect(failure.getByText("Load anyway")).toBeVisible();
  await expect(filePane(page).getByTestId("file-preview-download")).toBeVisible();
  await expect(failure.getByText("Try again")).toHaveCount(0);
  expect(fileReadCount(gate, "big.log")).toBe(0);
  expect(rangeReadCount(gate, "big.log")).toBe(0);

  await failure.getByText("Load anyway").click();
  await expect(row(page, 0, "Big 1")).toBeVisible({ timeout: COLD_WORKER_TIMEOUT });
  expect(rangeReadCount(gate, "big.log")).toBeGreaterThan(0);
  expect(fileReadCount(gate, "big.log")).toBe(0);
});

test("A 65 MiB log opens in the windowed viewer, and Source stays one view", async ({
  page,
  withWorkspace,
}) => {
  test.setTimeout(240_000);
  await openWorkspaceFiles(page, withWorkspace, { "big.log": filler(65 * MIB, "Big 1") });
  await openFile(page, "big.log");

  await expect(row(page, 0, "Big 1")).toBeVisible({ timeout: COLD_WORKER_TIMEOUT });
  await expect(filePane(page).getByLabel("Source for big.log")).toHaveCount(0);
  await expect(status(page)).toContainText("lines ·");
});

test("A 60 MiB log opens whole in the read-only source", async ({ page, withWorkspace }) => {
  test.setTimeout(240_000);
  await openWorkspaceFiles(page, withWorkspace, { "60mb.log": filler(60 * MIB, "Sixty 1") });
  await openFile(page, "60mb.log");

  const source = filePane(page).getByLabel("Source for 60mb.log");
  await expect(source).toBeVisible({ timeout: COLD_WORKER_TIMEOUT });
  await expect(source).toContainText("Sixty 1");
  await expect(filePane(page).getByRole("alert")).toHaveCount(0);
});
