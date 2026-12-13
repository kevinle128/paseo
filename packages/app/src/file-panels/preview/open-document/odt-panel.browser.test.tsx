import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import JSZip from "jszip";
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { formatFileSize } from "@/utils/format-file-size";
import { FileHandle } from "../../file/handle";
import { InMemoryFileSession } from "../../file/testing";
import { OpenDocumentPreview } from "./open-document-preview.web";

declare module "vitest/browser" {
  interface BrowserCommands {
    blockRequests(fragment: string): Promise<void>;
    unblockRequests(): Promise<void>;
  }
}

const PATH = "notes.odt";
const ODF_NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
const TOO_LARGE = "This file is too large to preview";

const odtContent = (body: string) =>
  `<office:document-content ${ODF_NS}><office:body><office:text>${body}</office:text></office:body></office:document-content>`;

/** A text document whose padding part makes the archive larger than the small cap of a test. */
async function smallOdt(): Promise<Uint8Array> {
  return new JSZip()
    .file("content.xml", odtContent("<text:p>Small text</text:p>"))
    .file("Pictures/pad.bin", new Uint8Array(2048), { compression: "STORE" })
    .generateAsync({ type: "uint8array" });
}

async function lockedOdt(): Promise<Uint8Array> {
  const response = await fetch(new URL("./test-fixtures/locked.odt", import.meta.url));
  return new Uint8Array(await response.arrayBuffer());
}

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
  await commands.unblockRequests();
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
        <I18nextProvider i18n={i18n}>{node}</I18nextProvider>
      </QueryClientProvider>,
    ),
  );
}

async function openPreview(bytes: Uint8Array, cap: number, onDownload: () => void = () => {}) {
  const session = new InMemoryFileSession();
  session.put(PATH, bytes, { silent: true });
  const opened = new FileHandle(session, { cwd: "/repo", path: PATH }, `/repo/${PATH}`);
  opened.setObserving(true);
  handle = opened;
  await mount(
    <OpenDocumentPreview
      kind="odt"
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

// The frame has `sandbox=""`, so `contentDocument` is null: read what it shows from its source.
function frame(): HTMLIFrameElement | null {
  return container.querySelector("iframe");
}

function frameText(): string | null {
  const found = frame();
  if (!found) return null;
  return new DOMParser().parseFromString(found.getAttribute("srcdoc") ?? "", "text/html").body
    .textContent;
}

async function submitPassword(password: string) {
  const input = byTestId("file-preview-password-input");
  if (!input) throw new Error("The password field is not rendered");
  await userEvent.fill(input, password);
  await press("file-preview-password-submit");
}

describe("OpenDocument text panel", () => {
  test("a file over the cap waits for Load anyway, then shows the page", async () => {
    const bytes = await smallOdt();
    await openPreview(bytes, 1024);

    await vi.waitFor(() => expect(byTestId("file-preview-failure")).not.toBeNull());
    expect(byTestId("file-preview-failure")?.textContent).toContain(TOO_LARGE);
    expect(byTestId("file-preview-failure-action")?.textContent).toBe("Load anyway");
    expect(byTestId("file-preview-download")).not.toBeNull();
    expect(frame()).toBeNull();

    await press("file-preview-failure-action");
    await vi.waitFor(() => expect(frameText()).toBe("Small text"), { timeout: 30_000 });
    expect(frame()?.getAttribute("title")).toBe("notes.odt: Page 1");
    expect(container.textContent).toContain(`1 page · ${formatFileSize(bytes.byteLength)}`);
  }, 60_000);

  test("a blocked worker shows Try again, and Try again opens the file", async () => {
    await commands.blockRequests("workers/open-document.js");
    await openPreview(await smallOdt(), 50 * 1024 * 1024);

    await vi.waitFor(() => expect(byTestId("file-preview-failure")).not.toBeNull(), {
      timeout: 30_000,
    });
    expect(byTestId("file-preview-failure")?.textContent).toContain(
      "The preview engine could not be loaded",
    );
    expect(byTestId("file-preview-failure-action")?.textContent).toBe("Try again");
    expect(byTestId("file-preview-download")).not.toBeNull();

    await commands.unblockRequests();
    await press("file-preview-failure-action");
    await vi.waitFor(() => expect(frameText()).toBe("Small text"), { timeout: 30_000 });
  }, 60_000);

  test("a damaged file shows its message with Try again and Download", async () => {
    let downloads = 0;
    await openPreview(new TextEncoder().encode("not a zip"), 50 * 1024 * 1024, () => {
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

  test("an encrypted file asks for the password", async () => {
    await openPreview(await lockedOdt(), 50 * 1024 * 1024);

    await vi.waitFor(() => expect(byTestId("file-preview-password-input")).not.toBeNull(), {
      timeout: 30_000,
    });
    await submitPassword("wrong");
    await vi.waitFor(() =>
      expect(byTestId("file-preview-password")?.textContent).toContain("The password is incorrect"),
    );

    await submitPassword("open me");
    await vi.waitFor(() => expect(frameText()).toBe("Unlocked Writer"), { timeout: 30_000 });
  }, 60_000);
});
