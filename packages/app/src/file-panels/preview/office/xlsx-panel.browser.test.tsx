/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- the test host renders each case with its own handlers */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PluginFile } from "@getpaseo/plugin/client";
import JSZip from "jszip";
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { FileHandle } from "../../file/handle";
import { InMemoryFileSession } from "../../file/testing";
import { XlsxPreview } from "./xlsx-panel.web";

const RELATIONSHIPS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const CAP = 50 * 1024 * 1024;

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;

beforeEach(async () => {
  await page.viewport(900, 700);
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  // A pane has a definite size; the grid fills it.
  container.style.cssText = "display:flex;flex-direction:column;width:800px;height:500px";
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  queryClient.clear();
  vi.unstubAllGlobals();
});

async function mount(node: ReactNode) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>{node}</I18nextProvider>
      </QueryClientProvider>,
    ),
  );
}

function byTestId(id: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
}

function grid(name: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[role="grid"][aria-label="${name}"]`);
}

/** Two animation frames: what a scroll needs to ask for and receive a new frame. */
function nextFrames(): Promise<void> {
  return new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
}

async function press(element: HTMLElement | null) {
  if (!element) throw new Error("The control is not rendered");
  await act(async () => element.click());
}

/** A workbook with one sheet per name; A1 and A5 of each hold a number, so a selection can move down. */
async function workbook(...names: string[]): Promise<Uint8Array> {
  const archive = new JSZip();
  archive.file(
    "xl/workbook.xml",
    `<workbook xmlns:r="${RELATIONSHIPS}"><sheets>${names
      .map((name, index) => `<sheet name="${name}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`)
      .join("")}</sheets></workbook>`,
  );
  archive.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships>${names
      .map(
        (_, index) =>
          `<Relationship Id="rId${index + 1}" Type="${RELATIONSHIPS}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
      )
      .join("")}</Relationships>`,
  );
  for (const [index] of names.entries())
    archive.file(
      `xl/worksheets/sheet${index + 1}.xml`,
      '<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="5"><c r="A5"><v>5</v></c></row></sheetData></worksheet>',
    );
  return archive.generateAsync({ type: "uint8array" });
}

function openFile(bytes: Uint8Array): {
  session: InMemoryFileSession;
  file: PluginFile;
  dispose: () => void;
} {
  const session = new InMemoryFileSession();
  session.put("report.xlsx", bytes, { silent: true });
  const handle = new FileHandle(
    session,
    { cwd: "/repo", path: "report.xlsx" },
    "/repo/report.xlsx",
  );
  handle.setObserving(true);
  return { session, file: handle.file, dispose: () => handle.dispose() };
}

describe("Excel panel", () => {
  test("shows the sheet and its count for a file under the cap", async () => {
    const { file, dispose } = openFile(await workbook("Summary"));
    await mount(<XlsxPreview file={file} hostId="host" cap={CAP} onDownload={() => {}} />);

    await vi.waitFor(() => expect(grid("Summary")).not.toBeNull(), { timeout: 50_000 });
    await vi.waitFor(() => expect(container.textContent).toContain("1 sheet"));
    expect(byTestId("file-preview-download")).toBeNull();
    dispose();
  }, 120_000);

  test("a file over the cap waits for Load anyway, offers Download, then shows the sheet", async () => {
    const bytes = await workbook("Summary");
    const { file, dispose } = openFile(bytes);
    // The zip is larger than the cap below.
    expect(bytes.length).toBeGreaterThan(1024);
    let downloads = 0;
    await mount(
      <XlsxPreview
        file={file}
        hostId="host"
        cap={1024}
        onDownload={() => {
          downloads += 1;
        }}
      />,
    );

    await vi.waitFor(() => expect(byTestId("file-preview-failure-action")).not.toBeNull());
    expect(byTestId("file-preview-failure-action")?.textContent).toBe("Load anyway");
    expect(byTestId("file-preview-download")).not.toBeNull();
    expect(grid("Summary")).toBeNull();

    await press(byTestId("file-preview-download"));
    expect(downloads).toBe(1);

    await press(byTestId("file-preview-failure-action"));
    await vi.waitFor(() => expect(grid("Summary")).not.toBeNull(), { timeout: 50_000 });
    dispose();
  }, 120_000);

  test("a failed read shows Try again and Download, and Try again reads the file again", async () => {
    const { session, file, dispose } = openFile(await workbook("Summary"));
    session.failNextRead("read failed");
    await mount(<XlsxPreview file={file} hostId="host" cap={CAP} onDownload={() => {}} />);

    await vi.waitFor(() => expect(byTestId("file-preview-failure")).not.toBeNull());
    expect(byTestId("file-preview-failure-action")?.textContent).toBe("Try again");
    expect(byTestId("file-preview-download")).not.toBeNull();
    expect(grid("Summary")).toBeNull();

    await press(byTestId("file-preview-failure-action"));
    await vi.waitFor(() => expect(grid("Summary")).not.toBeNull(), { timeout: 50_000 });
    dispose();
  }, 120_000);

  test("changing the language updates the sheet count and keeps the open workbook", async () => {
    const { file, dispose } = openFile(await workbook("Summary", "Details"));
    await mount(<XlsxPreview file={file} hostId="host" cap={CAP} onDownload={() => {}} />);
    await vi.waitFor(() => expect(grid("Summary")).not.toBeNull(), { timeout: 50_000 });
    await vi.waitFor(() => expect(container.textContent).toContain("2 sheets"));
    // A selection the reader made lives in the open engine's grid; a reopened workbook starts at A1.
    await act(async () => grid("Summary")?.focus());
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await vi.waitFor(() =>
      expect(grid("Summary")?.getAttribute("aria-activedescendant")).toMatch(/-office-cell-2-0$/),
    );

    try {
      await act(async () => {
        await i18n.changeLanguage("ja");
      });
      await vi.waitFor(() => expect(container.textContent).toContain("2 シート"), {
        timeout: 30_000,
      });
      const canvas = grid("Summary")?.querySelector("canvas");
      expect(canvas?.width ?? 0).toBeGreaterThan(0);
      // The selection survives, and the grid can still ask its engine for cells: a restart closes the
      // engine it replaces, so a frame asked for at once would fail and show "could not be drawn".
      expect(grid("Summary")?.getAttribute("aria-activedescendant")).toMatch(/-office-cell-2-0$/);
      await act(async () => {
        const scroller = grid("Summary");
        if (scroller) scroller.scrollTop = 300;
        await nextFrames();
      });
      expect(container.querySelector('[role="status"]')).toBeNull();
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(container.textContent).not.toContain("The preview engine was closed");

      // The switch is answered by the engine that opened the workbook.
      const details = [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find(
        (tab) => tab.textContent === "Details",
      );
      await press(details ?? null);
      await vi.waitFor(() => expect(grid("Details")).not.toBeNull(), { timeout: 30_000 });
      await vi.waitFor(() =>
        expect(grid("Details")?.querySelector("canvas")?.width ?? 0).toBeGreaterThan(0),
      );
      expect(container.querySelector('[role="alert"]')).toBeNull();
    } finally {
      await i18n.changeLanguage("en");
    }
    dispose();
  }, 120_000);
});
