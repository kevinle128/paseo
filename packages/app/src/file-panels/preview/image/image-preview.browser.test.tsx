// Ported from t3code (MIT), apps/web/src/components/files/PreviewImageContent.browser.test.tsx @ 5769aab5. See ../LICENSE.t3code
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { commands } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { BuiltinFilePanelView } from "../../builtin";
import { FileHandle } from "../../file/handle";
import { InMemoryFileSession } from "../../file/testing";
import type { BuiltinFilePanelProps } from "../../panels";
import { imagePreviewPanel } from "./definition";
import { ImagePreview } from "./image-preview.web";
import { photoHeicBytes } from "./test-photo-heic";
import { buildGrayTiff } from "./testing";

declare module "vitest/browser" {
  interface BrowserCommands {
    blockRequests(fragment: string): Promise<void>;
    unblockRequests(): Promise<void>;
  }
}

const NOOP = (): void => undefined;
const TOO_LARGE = "This file is too large to preview";
const ENGINE_UNREADABLE = "The preview engine could not be loaded";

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
  container.style.cssText = "display:flex;flex-direction:column;width:500px;height:600px";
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

async function openFile(name: string, bytes: Uint8Array) {
  const session = new InMemoryFileSession();
  session.put(name, bytes);
  const opened = new FileHandle(session, { cwd: "/repo", path: name }, `/repo/${name}`);
  opened.setObserving(true);
  await vi.waitFor(() => expect(opened.getSnapshot().status).toBe("ready"));
  handle = opened;
  return { session, file: opened.file };
}

async function renderTree(tree: React.ReactElement) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>{tree}</I18nextProvider>
      </QueryClientProvider>,
    ),
  );
}

async function mountPanel(file: BuiltinFilePanelProps["file"], path: string) {
  const props: BuiltinFilePanelProps = {
    file,
    host: { id: "host", label: "Host" },
    workspaceId: "workspace",
    params: { path },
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
  await renderTree(<BuiltinFilePanelView panel={imagePreviewPanel.catalog} {...props} />);
}

function byTestId(testID: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testID}"]`);
}

function image(): HTMLImageElement | null {
  return container.querySelector("img");
}

async function press(testID: string) {
  const button = byTestId(testID);
  if (!button) throw new Error(`${testID} is not rendered`);
  await act(async () => button.click());
}

it("fits a retried TIFF to the pane and follows later resizes", async () => {
  const { session, file } = await openFile("scan.tiff", buildGrayTiff(1600, 900));

  await renderTree(<ImagePreview file={file} hostId="host" cap={1024} onDownload={NOOP} />);

  await vi.waitFor(() => expect(byTestId("file-preview-failure")).not.toBeNull());
  expect(byTestId("file-preview-failure")?.textContent).toContain(TOO_LARGE);
  expect(byTestId("file-preview-download")).not.toBeNull();
  expect(image()).toBeNull();
  // The handle refuses a read past the cap from the file's known size, before any request.
  expect(session.reads).toHaveLength(0);

  await press("file-preview-failure-action");
  await vi.waitFor(() => expect(session.reads.at(-1)?.maxBytes).toBe(Infinity));

  await vi.waitFor(() => {
    expect(image()?.naturalWidth).toBe(1600);
    expect(image()?.getBoundingClientRect().width).toBeCloseTo(500, 0);
  });
  container.style.width = "340px";
  await vi.waitFor(() => expect(image()?.getBoundingClientRect().width).toBeCloseTo(340, 0));
});

it.each([
  { name: "photo.HEIC", width: 128, height: 128, bytes: photoHeicBytes },
  { name: "scan.TIFF", width: 3, height: 2, bytes: () => buildGrayTiff(3, 2) },
])(
  "converts $name after native decoding fails and releases its preview",
  async ({ name, width, height, bytes }) => {
    const { file } = await openFile(name, bytes());

    await mountPanel(file, name);

    // Chromium draws neither format, so only the worker can produce a drawn image.
    await vi.waitFor(() => {
      expect(image()?.src.startsWith("blob:")).toBe(true);
      expect(image()?.naturalWidth).toBe(width);
      expect(image()?.naturalHeight).toBe(height);
    });
    const decodedUrl = image()!.src;
    expect(byTestId("image-file-preview")).not.toBeNull();

    act(() => root.unmount());

    // A revoked blob URL cannot be fetched.
    await expect(fetch(decodedUrl)).rejects.toThrow();
    root = createRoot(container);
  },
);

it("shows the engine text with Download when the decoder worker is blocked, and decodes after Try again", async () => {
  const { file } = await openFile("photo.HEIC", photoHeicBytes());
  await commands.blockRequests("workers/image-decode.js");

  await mountPanel(file, "photo.HEIC");

  await vi.waitFor(() => expect(byTestId("file-preview-failure")).not.toBeNull());
  expect(byTestId("file-preview-failure")?.textContent).toContain(ENGINE_UNREADABLE);
  expect(byTestId("file-preview-failure-action")?.textContent).toBe("Try again");
  expect(byTestId("file-preview-download")).not.toBeNull();

  await commands.unblockRequests();
  await press("file-preview-failure-action");

  await vi.waitFor(() => {
    expect(image()?.src.startsWith("blob:")).toBe(true);
    expect(image()?.naturalWidth).toBe(128);
  });
});

it("shows the engine text with Download when the HEIC decoder file is blocked, and decodes after Try again", async () => {
  const { file } = await openFile("photo.HEIC", photoHeicBytes());
  await commands.blockRequests("heic-to/heic-to.js");

  await mountPanel(file, "photo.HEIC");

  await vi.waitFor(() => expect(byTestId("file-preview-failure")).not.toBeNull());
  const text = byTestId("file-preview-failure")?.textContent ?? "";
  expect(text).toContain(ENGINE_UNREADABLE);
  // The browser's own message for a failed import names the internal URL.
  expect(text).not.toContain("heic-to.js");
  expect(text).not.toContain("http");
  expect(byTestId("file-preview-download")).not.toBeNull();
  expect(byTestId("file-preview-failure-action")?.textContent).toBe("Try again");

  await commands.unblockRequests();
  await press("file-preview-failure-action");

  await vi.waitFor(() => {
    expect(image()?.src.startsWith("blob:")).toBe(true);
    expect(image()?.naturalWidth).toBe(128);
  });
});

it("shows the HEIF metadata error with Download when the first box runs past the end of the file", async () => {
  // The first box declares 36 bytes (00 00 00 24, "ftyp"), more than the 32 that are left.
  const { file } = await openFile("photo.heic", photoHeicBytes().slice(0, 32));

  await mountPanel(file, "photo.heic");

  await vi.waitFor(() => expect(byTestId("file-preview-failure")).not.toBeNull());
  expect(byTestId("file-preview-failure")?.textContent).toContain("Invalid HEIF metadata");
  expect(byTestId("file-preview-download")).not.toBeNull();
});
