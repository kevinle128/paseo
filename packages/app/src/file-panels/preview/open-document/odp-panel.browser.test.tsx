import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import JSZip from "jszip";
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { formatFileSize } from "@/utils/format-file-size";
import { FileHandle } from "../../file/handle";
import { InMemoryFileSession } from "../../file/testing";
import { OpenDocumentPreview } from "./open-document-preview.web";

const PATH = "deck.odp";
const ODP_NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"';
const TOO_LARGE = "This file is too large to preview";
const NUMBER = "<text:page-number>&lt;number&gt;</text:page-number>";

const slide = (name: string, body: string) =>
  `<draw:page draw:name="${name}"><draw:frame><draw:text-box>${body}</draw:text-box></draw:frame></draw:page>`;
const DECK = `<office:document-content ${ODP_NS}><office:body><office:presentation>${slide("Intro", `<text:p>Slide ${NUMBER}</text:p>`)}${slide(" ", `<text:p>${NUMBER} of 2</text:p>`)}</office:presentation></office:body></office:document-content>`;

/** A deck whose padding part makes the archive larger than the small cap of the test. */
async function smallDeck(): Promise<Uint8Array> {
  return new JSZip()
    .file("mimetype", "application/vnd.oasis.opendocument.presentation", { compression: "STORE" })
    .file("content.xml", DECK)
    .file("Pictures/pad.bin", new Uint8Array(2048), { compression: "STORE" })
    .generateAsync({ type: "uint8array" });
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
      kind="odp"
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

describe("OpenDocument presentation panel", () => {
  test("a deck over the cap waits for Load anyway, then shows its slides", async () => {
    const bytes = await smallDeck();
    await openPreview(bytes, 1024);

    await vi.waitFor(() => expect(byTestId("file-preview-failure")).not.toBeNull());
    expect(byTestId("file-preview-failure")?.textContent).toContain(TOO_LARGE);
    expect(byTestId("file-preview-failure-action")?.textContent).toBe("Load anyway");
    expect(byTestId("file-preview-download")).not.toBeNull();
    expect(frame()).toBeNull();

    await press("file-preview-failure-action");
    await vi.waitFor(() => expect(frameText()).toBe("Slide 1"), { timeout: 30_000 });
    expect(frame()?.getAttribute("title")).toBe("deck.odp: Intro");
    expect(byTestId("paged-document-position")?.textContent).toBe("Slide 1 of 2");
    expect(container.textContent).toContain(`2 slides · ${formatFileSize(bytes.byteLength)}`);

    const next = container.querySelector<HTMLElement>('[aria-label="Next slide"]');
    if (!next) throw new Error("Next slide is not rendered");
    await act(async () => next.click());
    await vi.waitFor(() => expect(frameText()).toBe("2 of 2"));
  }, 60_000);
});
