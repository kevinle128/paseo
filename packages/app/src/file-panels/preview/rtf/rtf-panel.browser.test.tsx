import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { commands } from "vitest/browser";
import { sourceFileBudgets } from "@/constants/resource-budget";
import { i18n } from "@/i18n/i18next";
import { formatFileSize } from "@/utils/format-file-size";
import { BuiltinFilePanelView } from "../../builtin";
import { FileHandle } from "../../file/handle";
import { InMemoryFileSession } from "../../file/testing";
import type { BuiltinFilePanelProps } from "../../panels";
import { rtfPreviewPanel } from "./definition";

declare module "vitest/browser" {
  interface BrowserCommands {
    blockRequests(fragment: string): Promise<void>;
    unblockRequests(): Promise<void>;
  }
}

const PATH = "letter.rtf";
const CHAPTERS =
  "{\\rtf1\\ansi\\pard\\pagebb Chapter one\\par\nChapter two\\par\nChapter three\\par\n\\pard Closing note\\par}";
const LOAD_ANYWAY = "Visible after Load anyway";
const TOO_LARGE = "This file is too large to preview";

const bigRtf = (extra = "") =>
  `{\\rtf1\\ansi ${LOAD_ANYWAY}\\par{\\*\\padding ${"x".repeat(8 * 1024 * 1024)}${extra}}}`;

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
  container.style.height = "600px";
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
          <BuiltinFilePanelView panel={rtfPreviewPanel.catalog} {...props} />
        </I18nextProvider>
      </QueryClientProvider>,
    ),
  );
}

function frame(): HTMLIFrameElement | null {
  return container.querySelector("iframe");
}

// The frame has `sandbox=""`, so `contentDocument` is null: read what it shows from its source.
function frameText(): string | null {
  const found = frame();
  if (!found) return null;
  return new DOMParser().parseFromString(found.getAttribute("srcdoc") ?? "", "text/html").body
    .textContent;
}

function byTestId(testID: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testID}"]`);
}

async function press(testID: string) {
  const button = byTestId(testID);
  if (!button) throw new Error(`${testID} is not rendered`);
  await act(async () => button.click());
}

it("shows the paged document", async () => {
  const { file } = await openFile(CHAPTERS);

  await mount(file);

  await vi.waitFor(() => expect(frameText()).toBe("Chapter one"));
  expect(byTestId("paged-document-position")?.textContent).toBe("Page 1 of 3");
  expect(container.textContent).toContain("3 pages");
});

it("caps the read with Load anyway and keeps the choice", async () => {
  const content = bigRtf();
  const size = new TextEncoder().encode(content).byteLength;
  const { session, file } = await openFile(content);

  await mount(file);

  await vi.waitFor(() => expect(byTestId("file-preview-failure")).not.toBeNull());
  const failure = byTestId("file-preview-failure");
  expect(failure?.textContent).toContain(TOO_LARGE);
  expect(failure?.textContent).toContain(formatFileSize(size));
  expect(failure?.textContent).toContain("Load anyway");
  expect(byTestId("file-preview-download")).not.toBeNull();
  expect(frame()).toBeNull();
  expect(session.reads).toHaveLength(0);

  await press("file-preview-failure-action");
  await vi.waitFor(() => expect(frameText()).toBe(LOAD_ANYWAY), { timeout: 20_000 });

  // A change on disk reads again with no cap: the too-large view never comes back.
  // Every change of the DOM from here on is checked, so a brief too-large view cannot slip by.
  const readsBefore = session.reads.length;
  const firstFrame = frame();
  let sawTooLarge = false;
  const observer = new MutationObserver(() => {
    if (container.textContent?.includes(TOO_LARGE)) sawTooLarge = true;
  });
  observer.observe(container, { childList: true, subtree: true, characterData: true });
  try {
    act(() => session.put(PATH, bigRtf("x")));
    // The new text parses again: its frame is a new element.
    await vi.waitFor(
      () => {
        const next = frame();
        expect(next).not.toBeNull();
        expect(next).not.toBe(firstFrame);
        expect(frameText()).toBe(LOAD_ANYWAY);
      },
      { timeout: 20_000 },
    );
  } finally {
    observer.disconnect();
  }
  expect(sawTooLarge).toBe(false);
  expect(container.textContent).not.toContain(TOO_LARGE);
  expect(session.reads.length).toBeGreaterThan(readsBefore);
  // The panel's cap is gone; only the host's whole-read limit bounds the read.
  expect(session.reads.at(-1)?.maxBytes).toBe(sourceFileBudgets.plain);
});

it("offers Download when the read fails", async () => {
  const { session, file } = await openFile(CHAPTERS);
  session.failNextRead("disk went away");

  await mount(file);

  await vi.waitFor(() => expect(byTestId("file-preview-download")).not.toBeNull());
  expect(container.textContent).toContain("disk went away");
  expect(frame()).toBeNull();
});

it("recovers from a blocked worker", async () => {
  const { file } = await openFile(CHAPTERS);
  await commands.blockRequests("workers/rtf.js");

  await mount(file);

  await vi.waitFor(() => expect(byTestId("file-preview-failure")).not.toBeNull());
  expect(byTestId("file-preview-failure")?.textContent).toContain(
    "The preview engine could not be loaded",
  );
  expect(byTestId("file-preview-failure-action")?.textContent).toBe("Try again");
  expect(byTestId("file-preview-download")).not.toBeNull();

  await commands.unblockRequests();
  await press("file-preview-failure-action");

  await vi.waitFor(() =>
    expect(byTestId("paged-document-position")?.textContent).toBe("Page 1 of 3"),
  );
});

it("shows the parser's failure and recovers after a fix", async () => {
  const { session, file } = await openFile("{\\rtf1 unclosed");

  await mount(file);

  await vi.waitFor(() => expect(byTestId("file-preview-failure")).not.toBeNull());
  expect(byTestId("file-preview-failure")?.textContent).toContain(
    "This rich text document is damaged",
  );
  expect(byTestId("file-preview-failure-action")?.textContent).toBe("Try again");
  expect(byTestId("file-preview-download")).not.toBeNull();

  act(() => session.put(PATH, "{\\rtf1 fixed}"));

  await vi.waitFor(() => expect(frameText()).toBe("fixed"));
});
