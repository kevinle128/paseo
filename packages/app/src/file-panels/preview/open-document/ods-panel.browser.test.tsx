import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import JSZip from "jszip";
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { PortalProvider } from "@gorhom/portal";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { formatFileSize } from "@/utils/format-file-size";
import { FileHandle } from "../../file/handle";
import { InMemoryFileSession } from "../../file/testing";
import { OpenDocumentPreview } from "./open-document-preview.web";
import { OdsWorkbookView } from "./ods-workbook-view.web";
import type { OdsWorkbook } from "./open-document-protocol";

const PATH = "budget.ods";
const ODS_NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"';
const TOO_LARGE = "This file is too large to preview";

const odsContent = (tables: string, styles = "") =>
  `<office:document-content ${ODS_NS}><office:automatic-styles>${styles}</office:automatic-styles><office:body><office:spreadsheet>${tables}</office:spreadsheet></office:body></office:document-content>`;
const row = (...cells: string[]) => `<table:table-row>${cells.join("")}</table:table-row>`;
const cell = (value: string) =>
  `<table:table-cell office:value-type="string"><text:p>${value}</text:p></table:table-cell>`;
const table = (name: string, ...rows: string[]) =>
  `<table:table table:name="${name}">${rows.join("")}</table:table>`;

async function workbookBytes(content: string, pad = 0): Promise<Uint8Array> {
  const archive = new JSZip()
    .file("mimetype", "application/vnd.oasis.opendocument.spreadsheet", { compression: "STORE" })
    .file("content.xml", content);
  if (pad) archive.file("Pictures/pad.bin", new Uint8Array(pad), { compression: "STORE" });
  return archive.generateAsync({ type: "uint8array" });
}

/** 150 one-column rows; the last is "Final shipment", on the fifth page of 32. */
const SHIPMENTS = odsContent(
  table(
    "Shipments",
    ...Array.from({ length: 150 }, (_, index) =>
      row(cell(index === 149 ? "Final shipment" : `Shipment ${index + 1}`)),
    ),
  ),
);

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;
let handle: FileHandle | null = null;

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:900px;height:700px";
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  act(() => root.unmount());
  handle?.dispose();
  handle = null;
  container.remove();
  queryClient.clear();
  vi.unstubAllGlobals();
});

async function mount(node: ReactNode) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <CoreRegistriesProvider>
            <PortalProvider>{node}</PortalProvider>
          </CoreRegistriesProvider>
        </I18nextProvider>
      </QueryClientProvider>,
    ),
  );
}

async function openPreview(
  bytes: Uint8Array,
  cap: number = 50 * 1024 * 1024,
  onDownload: () => void = () => {},
) {
  const session = new InMemoryFileSession();
  session.put(PATH, bytes, { silent: true });
  const opened = new FileHandle(session, { cwd: "/repo", path: PATH }, `/repo/${PATH}`);
  opened.setObserving(true);
  handle = opened;
  await mount(
    <OpenDocumentPreview
      kind="ods"
      hostId="remote-host"
      cap={cap}
      file={opened.file}
      onDownload={onDownload}
    />,
  );
}

function byTestId(testID: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
}

async function press(testID: string) {
  const button = byTestId(testID);
  if (!button) throw new Error(`${testID} is not rendered`);
  await act(async () => button.click());
}

// The menu renders through a portal, outside the container.
const menuItem = (testID: string) =>
  document.body.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
const textsOf = (selector: string) =>
  Array.from(container.querySelectorAll(selector)).map((node) => node.textContent ?? "");
const cells = () => textsOf('[role="cell"]');
const status = () => byTestId("ods-sheet-status")?.textContent;
const waitForCell = (value: string) =>
  vi.waitFor(() => expect(cells()).toContain(value), { timeout: 30_000 });

describe("OpenDocument spreadsheet panel", () => {
  test("a workbook over the cap waits for Load anyway, then shows its sheet", async () => {
    const bytes = await workbookBytes(
      odsContent(table("Sheet1", row(cell("Alpha")), row(cell("Beta")))),
      2048,
    );
    await openPreview(bytes, 1024);

    await vi.waitFor(() => expect(byTestId("file-preview-failure")).not.toBeNull());
    expect(byTestId("file-preview-failure")?.textContent).toContain(TOO_LARGE);
    expect(byTestId("file-preview-failure-action")?.textContent).toBe("Load anyway");
    expect(byTestId("file-preview-download")).not.toBeNull();
    expect(container.querySelector('[role="table"]')).toBeNull();

    await press("file-preview-failure-action");
    await waitForCell("Alpha");
    expect(status()).toBe(`Sheet 1 of 1 · 2 rows · 1 column · ${formatFileSize(bytes.byteLength)}`);
  }, 60_000);

  test("the sheet picker and Next sheet switch sheets", async () => {
    await openPreview(
      await workbookBytes(
        odsContent(table("First", row(cell("One"))) + table("Second", row(cell("Two")))),
      ),
    );
    await waitForCell("One");
    expect(status()).toContain("Sheet 1 of 2");
    expect(
      container.querySelector<HTMLButtonElement>('[aria-label="Previous sheet"]')?.disabled,
    ).toBe(true);

    await press("ods-sheet-picker");
    await vi.waitFor(() => expect(menuItem("ods-sheet-1")).not.toBeNull());
    await act(async () => menuItem("ods-sheet-1")?.click());
    await waitForCell("Two");
    expect(status()).toContain("Sheet 2 of 2");
    expect(cells()).not.toContain("One");

    await act(async () =>
      container.querySelector<HTMLElement>('[aria-label="Previous sheet"]')?.click(),
    );
    await waitForCell("One");
    await act(async () =>
      container.querySelector<HTMLElement>('[aria-label="Next sheet"]')?.click(),
    );
    await waitForCell("Two");
  }, 60_000);

  test("scrolling to the end loads the last rows from the worker", async () => {
    await openPreview(await workbookBytes(SHIPMENTS));
    await waitForCell("Shipment 1");
    const viewport = container.querySelector<HTMLElement>('[data-testid="table-preview-viewport"]');
    if (!viewport) throw new Error("The table has no viewport");
    viewport.focus();
    await userEvent.keyboard("{End}");
    await waitForCell("Final shipment");
    expect(textsOf('[role="rowheader"]')).toContain("150");
  }, 60_000);

  test("an empty sheet says so", async () => {
    await openPreview(await workbookBytes(odsContent('<table:table table:name="Blank"/>')));
    await vi.waitFor(() => expect(container.textContent).toContain("This sheet is empty."), {
      timeout: 30_000,
    });
    expect(status()).toMatch(/^Sheet 1 of 1 · 0 rows · 0 columns · /);
  }, 60_000);

  test("hidden columns keep their sheet letters", async () => {
    const hidden = table(
      "Data",
      '<table:table-column/><table:table-column table:visibility="collapse"/><table:table-column/>',
      row(cell("alpha"), cell("beta"), cell("gamma")),
      `<table:table-row table:visibility="filter">${cell("skipped")}</table:table-row>`,
      row(cell("delta"), cell("epsilon"), cell("zeta")),
    );
    await openPreview(await workbookBytes(odsContent(hidden)));
    await waitForCell("alpha");
    expect(textsOf('[role="columnheader"]').map((text) => text.slice(0, 1))).toEqual(["A", "C"]);
    expect(cells()).toEqual(["alpha", "gamma", "delta", "zeta"]);
  }, 60_000);

  test("a damaged file shows its message with Try again and Download", async () => {
    let downloads = 0;
    await openPreview(new TextEncoder().encode("not a zip"), undefined, () => {
      downloads += 1;
    });
    await vi.waitFor(() => expect(byTestId("file-preview-failure")).not.toBeNull(), {
      timeout: 30_000,
    });
    expect(byTestId("file-preview-failure")?.textContent).toContain(
      i18n.t("panels.file.preview.failure.zipUnreadable"),
    );
    expect(byTestId("file-preview-failure-action")?.textContent).toBe("Try again");
    await press("file-preview-download");
    expect(downloads).toBe(1);
  }, 60_000);

  test("a workbook of 100 sheets reaches its last sheet in a short window", async () => {
    container.style.height = "320px";
    const sheets = Array.from({ length: 100 }, (_, index) =>
      table(`Sheet ${index + 1}`, row(cell(`Cell of sheet ${index + 1}`))),
    );
    await openPreview(await workbookBytes(odsContent(sheets.join(""))));
    await waitForCell("Cell of sheet 1");

    await press("ods-sheet-picker");
    await vi.waitFor(() => expect(menuItem("ods-sheet-0")).not.toBeNull());
    const last = menuItem("ods-sheet-99");
    if (!last) throw new Error("The last sheet has no menu item");
    // The menu is bounded to the window and scrolls: the last item starts out of view. The menu is
    // placed after its first layout, so wait for the bounded placement.
    await vi.waitFor(() =>
      expect(last.getBoundingClientRect().bottom).toBeGreaterThan(window.innerHeight),
    );
    await act(async () => {
      last.scrollIntoView();
    });
    expect(last.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight);
    await act(async () => last.click());
    await waitForCell("Cell of sheet 100");
    expect(status()).toContain("Sheet 100 of 100");
  }, 60_000);
});

const small: OdsWorkbook = {
  type: "ods",
  sheets: [
    {
      name: "Small",
      rows: [["a"], ["b"]],
      truncated: false,
      rowCount: 2,
      columns: 1,
      rowIndexes: undefined,
      columnIndexes: undefined,
    },
  ],
};
const noop = () => {};

describe("the sheet copy", () => {
  const view = (copy: { sheet: number; text: string } | null) => (
    <OdsWorkbookView
      workbook={small}
      name="small.ods"
      sizeBytes={10}
      pages={new Map()}
      copy={copy}
      onLoadPage={noop}
      onSelectSheet={noop}
    />
  );

  function copyWholeSheet(): { data: string; prevented: boolean } {
    const target = container.querySelector('[role="table"]');
    if (!target) throw new Error("The table is not rendered");
    window.getSelection()?.selectAllChildren(target);
    const clipboardData = new DataTransfer();
    const event = new ClipboardEvent("copy", { clipboardData, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return { data: clipboardData.getData("text/plain"), prevented: event.defaultPrevented };
  }

  test("waits for the text of the sheet and never copies the rows on screen alone", async () => {
    await mount(view(null));
    await vi.waitFor(() => expect(cells()).toEqual(["a", "b"]));
    expect(byTestId("ods-sheet-status")?.getAttribute("data-copy-ready")).toBeNull();

    let copied = { data: "", prevented: false };
    await act(async () => {
      copied = copyWholeSheet();
    });
    expect(copied).toEqual({ data: "", prevented: true });
    expect(byTestId("ods-sheet-copy-preparing")?.textContent).toBe(
      i18n.t("panels.file.preview.sheet.copyPreparing"),
    );

    await mount(view({ sheet: 0, text: "a\r\nb" }));
    expect(byTestId("ods-sheet-copy-preparing")).toBeNull();
    expect(byTestId("ods-sheet-status")?.getAttribute("data-copy-ready")).toBe("true");
    await act(async () => {
      copied = copyWholeSheet();
    });
    expect(copied).toEqual({ data: "a\r\nb", prevented: true });
  }, 60_000);
});
