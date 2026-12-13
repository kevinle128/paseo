// Vitest browser mode runs each test file in its own document. These tests need that: an engine
// module loads once per document and the loader keeps it, so a file that loaded pdf.js earlier
// would never make the request a blocked-load test waits for.
/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- the test host renders the panel with a no-op download handler */
import type { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { commands, page } from "vitest/browser";
import { InMemoryFileSession } from "../../file/testing";
import type { FileHandle } from "../../file/handle";
import { PdfPreview } from "./pdf-panel.web";
import { newQueryClient, openHandle, PdfTestHost } from "./pdf-test-host";
import { testPdf } from "./test-pdfs";

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;
let handle: FileHandle | null = null;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient = newQueryClient();
  container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:500px;height:600px";
  document.body.appendChild(container);
  root = createRoot(container);
  await commands.startRequestRecording(location.origin);
});

afterEach(async () => {
  act(() => root.unmount());
  container.remove();
  queryClient.clear();
  handle?.dispose();
  handle = null;
  await commands.unblockRequests();
  // A failing test still has to release the context-wide route.
  await commands.stopRequestRecording().catch(() => undefined);
  vi.unstubAllGlobals();
});

async function mountPdf() {
  const session = new InMemoryFileSession();
  session.put("report.pdf", testPdf());
  handle = await openHandle(session, "report.pdf");
  const file = handle.file;
  await act(async () =>
    root.render(
      <PdfTestHost client={queryClient}>
        <PdfPreview
          file={file}
          hostId="host"
          cap={1024 * 1024}
          positionKey="host:/repo/report.pdf"
          onDownload={() => {}}
        />
      </PdfTestHost>,
    ),
  );
}

describe("pdf engine retry", () => {
  test("shows Try again when pdf.js does not load, then opens the PDF", async () => {
    await commands.blockRequests("/pdfjs/pdf.min.mjs");
    await mountPdf();
    await expect
      .element(page.getByText("The preview engine could not be loaded"), { timeout: 15_000 })
      .toBeVisible();
    await expect.element(page.getByTestId("file-preview-download")).toBeVisible();
    await commands.unblockRequests();
    await page.getByRole("button", { name: "Try again" }).click();
    await expect.element(page.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
  });

  test("shows Try again when the pdf.js worker does not start, then opens the PDF", async () => {
    await commands.blockRequests("/pdfjs/pdf.worker.min.mjs");
    await mountPdf();
    await expect
      .element(page.getByText("The preview engine could not be loaded"), { timeout: 15_000 })
      .toBeVisible();
    await expect.element(page.getByTestId("file-preview-download")).toBeVisible();
    await commands.unblockRequests();
    await page.getByRole("button", { name: "Try again" }).click();
    await expect.element(page.getByText("1 / 2 pages"), { timeout: 10_000 }).toBeVisible();
  }, 30_000);
});
