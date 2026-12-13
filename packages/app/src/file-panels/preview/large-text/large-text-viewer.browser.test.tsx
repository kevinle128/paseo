import React, { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, page } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { FileHandle } from "../../file/handle";
import { InMemoryFileSession } from "../../file/testing";
import { PreviewDownloadButton } from "../download-button";
import { LARGE_TEXT_MAX_BYTES } from "../limits";
import { LargeTextViewer, type LargeTextViewerProps } from "./large-text-viewer.web";
import { PreviewPositionKey } from "./position-memory";

declare module "vitest/browser" {
  interface BrowserCommands {
    blockRequests(fragment: string): Promise<void>;
    unblockRequests(): Promise<void>;
  }
}

const COLD_WORKER_TIMEOUT = { timeout: 30_000 };
// Each case waits on a real worker, so it outlives the default test timeout.
const TEST_TIMEOUT = 60_000;

/** A session that counts the range reads it serves. */
class CountingSession extends InMemoryFileSession {
  rangeReads = 0;

  override async readRange(input: Parameters<InMemoryFileSession["readRange"]>[0]) {
    this.rangeReads += 1;
    return super.readRange(input);
  }
}

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  // The worker updates the table on its own schedule, so the test waits for what the user sees.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:800px;height:480px";
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  root.unmount();
  container.remove();
  vi.unstubAllGlobals();
});

function openFile(session: InMemoryFileSession, path: string, content: string | Uint8Array) {
  session.put(path, content);
  const handle = new FileHandle(session, { cwd: "/repo", path }, `/repo/${path}`);
  handle.setObserving(true);
  return handle.file;
}

/** `lines` lines of exactly 100 bytes, each `Entry N: ` and then filler. */
function logBytes(lines: number): Uint8Array {
  const encoder = new TextEncoder();
  const bytes = new Uint8Array(lines * 100);
  for (let line = 0; line < lines; line++) {
    const text = `Entry ${line + 1}: `.padEnd(99, "x");
    bytes.set(encoder.encode(`${text}\n`), line * 100);
  }
  return bytes;
}

function renderViewer(props: Partial<LargeTextViewerProps> & Pick<LargeTextViewerProps, "source">) {
  root.render(
    createElement(
      PreviewPositionKey.Provider,
      { value: "test-position" },
      createElement(LargeTextViewer, {
        name: "big.log",
        delimiter: null,
        attempt: 0,
        onRetry: () => {},
        failureActions: createElement(PreviewDownloadButton, { onPress: () => {} }),
        ...props,
      }),
    ),
  );
}

function row(index: number): string | null {
  return container.querySelector(`[data-preview-row="${index}"]`)?.textContent ?? null;
}

describe("LargeTextViewer over a file read by range", () => {
  it(
    "shows the first lines and counts every line of a 12 MiB log",
    async () => {
      const session = new CountingSession();
      const file = openFile(session, "big.log", logBytes(120_000));

      renderViewer({ source: { file, sizeBytes: file.size } });

      await vi.waitFor(() => expect(row(0)).toContain("Entry 1:"), COLD_WORKER_TIMEOUT);
      await expect
        .element(page.getByTestId("table-preview-status"), COLD_WORKER_TIMEOUT)
        .toHaveTextContent("120,000 lines ·");
      expect(session.rangeReads).toBeGreaterThan(1);
    },
    TEST_TIMEOUT,
  );

  it(
    "fails with Try again and Download when the file keeps changing, then loads after Try again",
    async () => {
      const session = new CountingSession();
      const content = logBytes(120_000);
      const file = openFile(session, "live.log", content);
      let writing = true;
      const write = () => {
        if (!writing) return;
        session.put("live.log", content);
        requestAnimationFrame(write);
      };
      requestAnimationFrame(write);

      renderViewer({ source: { file, sizeBytes: file.size } });

      await expect
        .element(page.getByRole("alert"), COLD_WORKER_TIMEOUT)
        .toHaveTextContent("The file changed while it loaded. Try again.");
      await expect.element(page.getByRole("button", { name: "Try again" })).toBeVisible();
      await expect.element(page.getByTestId("file-preview-download")).toBeVisible();

      writing = false;
      renderViewer({
        source: { file, sizeBytes: file.size },
        attempt: 1,
      });

      await vi.waitFor(() => expect(row(0)).toContain("Entry 1:"), COLD_WORKER_TIMEOUT);
    },
    TEST_TIMEOUT,
  );

  it(
    "shows GBK text that follows a long ASCII part",
    async () => {
      const session = new CountingSession();
      const ascii = logBytes(50_000);
      const bytes = new Uint8Array(ascii.length + 5);
      bytes.set(ascii);
      bytes.set([0xd6, 0xd0, 0xce, 0xc4, 0x0a], ascii.length);
      const file = openFile(session, "gbk.log", bytes);

      renderViewer({ source: { file, sizeBytes: file.size }, revealLine: 50_001 });

      await vi.waitFor(() => expect(row(50_000)).toContain("中文"), COLD_WORKER_TIMEOUT);
      expect(container.querySelector('[data-testid="file-preview-failure"]')).toBeNull();
    },
    TEST_TIMEOUT,
  );

  it(
    "shows the size, Load anyway and Download for a file over the cap, and reads nothing",
    async () => {
      const session = new CountingSession();
      const file = openFile(session, "small.log", "one\n");
      let loadAnyway = 0;

      renderViewer({
        source: { file, sizeBytes: LARGE_TEXT_MAX_BYTES + 1 },
        onLoadAnyway: () => {
          loadAnyway += 1;
        },
      });

      await expect
        .element(page.getByRole("alert"), COLD_WORKER_TIMEOUT)
        .toHaveTextContent("This file is too large to preview");
      await expect.element(page.getByRole("alert")).toHaveTextContent("256.0 MB");
      await expect.element(page.getByTestId("file-preview-download")).toBeVisible();
      expect(container.textContent).not.toContain("Try again");
      expect(session.rangeReads).toBe(0);

      await page.getByRole("button", { name: "Load anyway" }).click();
      expect(loadAnyway).toBe(1);
    },
    TEST_TIMEOUT,
  );

  it(
    "shows the engine text with Try again and Download when the worker cannot load",
    async () => {
      const session = new CountingSession();
      const file = openFile(session, "small.log", "one\ntwo\n");
      await commands.blockRequests("workers/large-text.js");
      try {
        renderViewer({ source: { file, sizeBytes: file.size } });

        await expect
          .element(page.getByRole("alert"), COLD_WORKER_TIMEOUT)
          .toHaveTextContent("The preview engine could not be loaded");
        await expect.element(page.getByRole("button", { name: "Try again" })).toBeVisible();
        await expect.element(page.getByTestId("file-preview-download")).toBeVisible();
      } finally {
        await commands.unblockRequests();
      }
    },
    TEST_TIMEOUT,
  );

  it(
    "reports whether each load worked",
    async () => {
      const session = new CountingSession();
      const file = openFile(session, "ok.log", logBytes(2_000));
      const settled: boolean[] = [];

      renderViewer({
        source: { file, sizeBytes: file.size },
        onSettled: (ok) => settled.push(ok),
      });
      await vi.waitFor(() => expect(settled).toEqual([true]), COLD_WORKER_TIMEOUT);

      renderViewer({
        source: { file, sizeBytes: LARGE_TEXT_MAX_BYTES + 1 },
        attempt: 1,
        onSettled: (ok) => settled.push(ok),
      });
      await vi.waitFor(() => expect(settled).toEqual([true, false]), COLD_WORKER_TIMEOUT);
    },
    TEST_TIMEOUT,
  );
});
