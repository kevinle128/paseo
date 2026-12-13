import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { commands } from "vitest/browser";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-context";
import type { RecordedRequests } from "../../../../test-stubs/browser-request-recording";
import { sourceFileBudgets } from "@/constants/resource-budget";
import { i18n } from "@/i18n/i18next";
import { formatFileSize } from "@/utils/format-file-size";
import { BuiltinFilePanelView } from "../../builtin";
import { FileHandle } from "../../file/handle";
import { InMemoryFileSession } from "../../file/testing";
import type { BuiltinFilePanelProps } from "../../panels";
import { notebookPreviewPanel } from "./definition";

declare module "vitest/browser" {
  interface BrowserCommands {
    startRequestRecording(origin: string): Promise<void>;
    stopRequestRecording(): Promise<RecordedRequests>;
    blockRequests(fragment: string): Promise<void>;
    unblockRequests(): Promise<void>;
  }
}

// Each test opens its own path: the preview keeps scroll positions per path for the session.
let testCount = 0;
let PATH = "analysis.ipynb";
const TOO_LARGE = "This file is too large to preview";

interface CellInput {
  cell_type: "markdown" | "code";
  source: string;
  outputs?: unknown[];
}

function notebook(items: CellInput[]): string {
  return JSON.stringify({
    nbformat: 4,
    nbformat_minor: 5,
    metadata: { language_info: { name: "python" } },
    cells: items.map((cell) => ({ metadata: {}, ...cell })),
  });
}

const MIXED = notebook([
  { cell_type: "markdown", source: "# Title\n\n[home](https://example.com) text" },
  {
    cell_type: "code",
    source: "print('hi')",
    outputs: [
      { output_type: "stream", name: "stdout", text: "hi\n" },
      {
        output_type: "display_data",
        data: { "text/html": "<p>Bold<script>alert(1)</script>l</p>" },
        metadata: {},
      },
    ],
  },
]);

const manyCells = (count: number) =>
  notebook(
    Array.from({ length: count }, (_, index) => ({
      cell_type: "markdown" as const,
      source: `Cell text ${index}`,
    })),
  );

const bigNotebook = (extra = "") =>
  notebook([{ cell_type: "markdown", source: `Visible after Load anyway${extra}` }]).replace(
    '"metadata":{}',
    `"metadata":{"padding":"${"x".repeat(8 * 1024 * 1024)}"}`,
  );

const SILENT_TOASTS: ToastApi = {
  show: () => () => {},
  copied: () => {},
  error: () => {},
};

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;
let handle: FileHandle | null = null;

beforeEach(async () => {
  await i18n.changeLanguage("en");
  testCount += 1;
  PATH = `analysis-${testCount}.ipynb`;
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  container.style.height = "600px";
  container.style.display = "flex";
  container.style.flexDirection = "column";
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await commands.unblockRequests();
  act(() => root.unmount());
  handle?.dispose();
  handle = null;
  container.remove();
  queryClient.clear();
  vi.unstubAllGlobals();
});

async function openFile(content: string) {
  const session = new InMemoryFileSession();
  session.put(PATH, content);
  const opened = new FileHandle(session, { cwd: "/repo", path: PATH }, `/repo/${PATH}`);
  opened.setObserving(true);
  await vi.waitFor(() => expect(opened.getSnapshot().status).toBe("ready"));
  handle = opened;
  return { session, file: opened.file };
}

async function mount(file: BuiltinFilePanelProps["file"]) {
  const props: BuiltinFilePanelProps = {
    file,
    host: { id: "host", label: "Host" },
    workspaceId: "workspace",
    params: { path: PATH },
    revision: 0,
    layout: { compact: false, platform: "web" },
    theme: {} as BuiltinFilePanelProps["theme"],
    tab: {
      id: "tab",
      state: undefined,
      setModified: () => {},
      setTitle: () => {},
      setState: () => {},
    },
  };
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <ToastApiProvider api={SILENT_TOASTS}>
            <BuiltinFilePanelView panel={notebookPreviewPanel.catalog} {...props} />
          </ToastApiProvider>
        </I18nextProvider>
      </QueryClientProvider>,
    ),
  );
}

function byTestId(testID: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testID}"]`);
}

function cells(): NodeListOf<Element> {
  return container.querySelectorAll("[data-notebook-cell]");
}

async function press(testID: string) {
  const button = byTestId(testID);
  if (!button) throw new Error(`${testID} is not rendered`);
  await act(async () => button.click());
}

it("shows cells and saved outputs, and keeps notebook text inert", async () => {
  const { file } = await openFile(MIXED);

  await mount(file);

  await vi.waitFor(() => expect(cells()).toHaveLength(2));
  expect(byTestId("notebook-status")?.textContent).toContain("2 cells · python");
  expect(container.textContent).toContain("Saved outputs only. Code is never executed.");
  expect(container.textContent).toContain("Title");
  expect(container.textContent).toContain("hi");
  // Notebook Markdown never makes a link or loads an image.
  expect(container.querySelector("a")).toBeNull();
  expect(container.querySelector("img")).toBeNull();
  expect(container.textContent).toContain("home");

  await vi.waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
  const frame = container.querySelector("iframe")!;
  expect(frame.getAttribute("sandbox")).toContain("allow-same-origin");
  expect(frame.getAttribute("sandbox")).not.toContain("allow-scripts");
  const body = new DOMParser().parseFromString(frame.getAttribute("srcdoc") ?? "", "text/html");
  expect(body.body.textContent).toBe("Boldl");
  expect(body.querySelector("script")).toBeNull();
});

it("shows more cells in pages", async () => {
  const { file } = await openFile(manyCells(45));

  await mount(file);

  await vi.waitFor(() => expect(cells()).toHaveLength(20));
  expect(byTestId("notebook-status")?.textContent).toContain("45 cells · python");
  await press("notebook-show-more");
  expect(cells()).toHaveLength(40);
});

it("says so when the notebook is empty", async () => {
  const { file } = await openFile(notebook([]));

  await mount(file);

  await vi.waitFor(() => expect(container.textContent).toContain("This notebook is empty."));
});

it("shows the parser failure with Download", async () => {
  const { session, file } = await openFile('{"nbformat":3,"cells":[]}');

  await mount(file);

  await vi.waitFor(() => expect(byTestId("file-preview-failure")).not.toBeNull());
  expect(byTestId("file-preview-failure")?.textContent).toContain(
    "Preview supports version 4 notebooks",
  );
  expect(byTestId("file-preview-download")).not.toBeNull();

  act(() => session.put(PATH, MIXED));
  await vi.waitFor(() => expect(cells()).toHaveLength(2));
});

it("recovers from a blocked worker", async () => {
  const { file } = await openFile(MIXED);
  await commands.blockRequests("workers/notebook.js");

  await mount(file);

  await vi.waitFor(() => expect(byTestId("file-preview-failure")).not.toBeNull());
  expect(byTestId("file-preview-failure")?.textContent).toContain(
    "The preview engine could not be loaded",
  );
  expect(byTestId("file-preview-failure-action")?.textContent).toBe("Try again");
  expect(byTestId("file-preview-download")).not.toBeNull();

  await commands.unblockRequests();
  await press("file-preview-failure-action");

  await vi.waitFor(() => expect(cells()).toHaveLength(2));
});

it("caps the read with Load anyway and never shows the too-large view again after it", async () => {
  const content = bigNotebook();
  const size = new TextEncoder().encode(content).byteLength;
  const { session, file } = await openFile(content);

  await mount(file);

  await vi.waitFor(() => expect(byTestId("file-preview-failure")).not.toBeNull());
  const failure = byTestId("file-preview-failure");
  expect(failure?.textContent).toContain(TOO_LARGE);
  expect(failure?.textContent).toContain(formatFileSize(size));
  expect(failure?.textContent).toContain("Load anyway");
  expect(byTestId("file-preview-download")).not.toBeNull();
  expect(session.reads).toHaveLength(0);

  await press("file-preview-failure-action");
  await vi.waitFor(() => expect(cells()).toHaveLength(1), { timeout: 20_000 });

  let sawTooLarge = false;
  const observer = new MutationObserver(() => {
    if (container.textContent?.includes(TOO_LARGE)) sawTooLarge = true;
  });
  observer.observe(container, { childList: true, subtree: true, characterData: true });
  try {
    act(() => session.put(PATH, bigNotebook(" again")));
    await vi.waitFor(
      () => expect(container.textContent).toContain("Visible after Load anyway again"),
      {
        timeout: 20_000,
      },
    );
  } finally {
    observer.disconnect();
  }
  expect(sawTooLarge).toBe(false);
  // Load anyway lifts the notebook's 8 MiB cap up to the text panel's whole-read limit; a file
  // past that limit opens in the windowed viewer instead of the Preview.
  expect(session.reads.at(-1)?.maxBytes).toBe(sourceFileBudgets.plain);
});

it("offers Download when the read fails", async () => {
  const { session, file } = await openFile(MIXED);
  session.failNextRead("disk went away");

  await mount(file);

  await vi.waitFor(() => expect(byTestId("file-preview-download")).not.toBeNull());
  expect(container.textContent).toContain("disk went away");
});

it("reads a notebook under the cap at once", async () => {
  const content = notebook([{ cell_type: "markdown", source: "Small" }]).replace(
    '"metadata":{}',
    `"metadata":{"padding":"${"x".repeat(1_500_000)}"}`,
  );
  const { session, file } = await openFile(content);

  await mount(file);

  await vi.waitFor(() => expect(cells()).toHaveLength(1));
  expect(container.textContent).not.toContain(TOO_LARGE);
  expect(byTestId("file-preview-failure")).toBeNull();
  expect(session.reads.length).toBeGreaterThan(0);
});

it("returns a reopened notebook to the cell it was scrolled to", async () => {
  const { file } = await openFile(manyCells(45));
  await mount(file);
  await vi.waitFor(() => expect(cells()).toHaveLength(20));
  await press("notebook-show-more");
  const viewport = byTestId("notebook-preview-viewport")!;
  const target = cells()[30] as HTMLElement;
  await act(async () => {
    viewport.scrollTop += target.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    viewport.dispatchEvent(new Event("scroll"));
  });

  act(() => root.unmount());
  root = createRoot(container);
  await mount(file);

  await vi.waitFor(() => expect(cells()).toHaveLength(40));
  const reopened = byTestId("notebook-preview-viewport")!;
  const top = reopened.getBoundingClientRect().top;
  const first = Array.from(cells()).findIndex((node) => node.getBoundingClientRect().bottom > top);
  expect(first).toBe(30);
});

const EXTERNAL_HTML = [
  '<p id="kept">kept text</p>',
  '<img src="https://x.dev/a.png" alt="remote">',
  '<a href="https://x.dev">remote link</a>',
  '<form action="https://x.dev"><input name="q"></form>',
  "<style>@import url(https://x.dev/s.css); p { background: url(https://x.dev/bg.png) }</style>",
  '<link rel="stylesheet" href="https://x.dev/l.css">',
].join("");

it("loads nothing external from an HTML output", async () => {
  const { file } = await openFile(
    notebook([
      {
        cell_type: "code",
        source: "display(html)",
        outputs: [
          { output_type: "display_data", data: { "text/html": EXTERNAL_HTML }, metadata: {} },
        ],
      },
    ]),
  );
  await commands.startRequestRecording(location.origin);
  let recorded: RecordedRequests;
  try {
    await mount(file);
    await vi.waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
    // Let any request that a leak would start leave the page.
    await new Promise((resolve) => setTimeout(resolve, 300));
  } finally {
    recorded = await commands.stopRequestRecording();
  }

  const srcdoc = container.querySelector("iframe")!.getAttribute("srcdoc") ?? "";
  const body = new DOMParser().parseFromString(srcdoc, "text/html").body;
  expect(body.textContent).toContain("kept text");
  for (const selector of ["img", "a", "form", "link", "style", "script"]) {
    expect(body.querySelector(selector)).toBeNull();
  }
  expect(body.innerHTML).not.toContain("x.dev");
  expect(recorded.external).toEqual([]);
});
