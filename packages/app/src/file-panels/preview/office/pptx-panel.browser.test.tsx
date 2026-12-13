/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- the test host renders each case with its own handlers */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PluginFile } from "@getpaseo/plugin/client";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { FileHandle } from "../../file/handle";
import { InMemoryFileSession } from "../../file/testing";
import { PptxPreview } from "./pptx-panel.web";
import { buildDeck } from "./test-fixtures/deck";

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  // A pane has a definite size; the slide column scrolls inside it.
  container.style.cssText = "display:flex;flex-direction:column;width:900px;height:700px";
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

async function press(id: string) {
  const button = byTestId(id);
  if (!button) throw new Error(`${id} is not rendered`);
  await act(async () => button.click());
}

function openFile(bytes: Uint8Array): {
  session: InMemoryFileSession;
  file: PluginFile;
  dispose: () => void;
} {
  const session = new InMemoryFileSession();
  session.put("deck.pptx", bytes, { silent: true });
  const handle = new FileHandle(session, { cwd: "/repo", path: "deck.pptx" }, "/repo/deck.pptx");
  handle.setObserving(true);
  return { session, file: handle.file, dispose: () => handle.dispose() };
}

describe("PowerPoint panel", () => {
  test("a file past the cap waits for Load anyway, then shows the slides", async () => {
    const { file, dispose } = openFile(await buildDeck());
    let downloads = 0;
    await mount(
      <PptxPreview
        file={file}
        hostId="host"
        cap={1024}
        onDownload={() => {
          downloads += 1;
        }}
      />,
    );

    await vi.waitFor(() => expect(byTestId("file-preview-failure")).not.toBeNull(), {
      timeout: 30_000,
    });
    expect(byTestId("file-preview-failure-action")?.textContent).toBe("Load anyway");
    expect(byTestId("file-preview-failure")?.textContent).toMatch(/\d+(\.\d)? (KB|B)/);
    expect(byTestId("file-preview-download")).not.toBeNull();
    expect(byTestId("presentation-position")).toBeNull();
    await press("file-preview-download");
    expect(downloads).toBe(1);

    await press("file-preview-failure-action");
    await vi.waitFor(
      () => expect(byTestId("presentation-position")?.textContent).toBe("Slide 1 of 2"),
      { timeout: 50_000 },
    );
    dispose();
  }, 120_000);

  test("Load anyway still stops a deck whose entries expand past 50 MiB, and offers Download", async () => {
    const { file, dispose } = openFile(await buildDeck({ filler: 51 * 1024 * 1024 }));
    let downloads = 0;
    await mount(
      <PptxPreview
        file={file}
        hostId="host"
        cap={1024}
        onDownload={() => {
          downloads += 1;
        }}
      />,
    );

    await vi.waitFor(
      () => expect(byTestId("file-preview-failure-action")?.textContent).toBe("Load anyway"),
      { timeout: 30_000 },
    );
    await press("file-preview-failure-action");
    await vi.waitFor(
      () =>
        expect(byTestId("file-preview-failure")?.textContent).toContain(
          "The expanded document is too large to preview safely.",
        ),
      { timeout: 50_000 },
    );
    expect(byTestId("presentation-position")).toBeNull();
    await press("file-preview-download");
    expect(downloads).toBe(1);
    dispose();
  }, 120_000);

  test("a host that sends no bytes shows the update-host text and offers Download", async () => {
    const { session, file, dispose } = openFile(await buildDeck());
    session.failNextRead(
      "The host sent no bytes for deck.pptx. Update the host to open this file.",
    );
    let downloads = 0;
    await mount(
      <PptxPreview
        file={file}
        hostId="host"
        cap={50 * 1024 * 1024}
        onDownload={() => {
          downloads += 1;
        }}
      />,
    );

    await vi.waitFor(
      () =>
        expect(byTestId("file-preview-failure")?.textContent).toContain(
          "The host sent no bytes for deck.pptx. Update the host to open this file.",
        ),
      { timeout: 30_000 },
    );
    expect(byTestId("file-preview-failure-action")?.textContent).toBe("Try again");
    await press("file-preview-download");
    expect(downloads).toBe(1);

    // Only the failed read was refused: Try again reads the deck.
    await press("file-preview-failure-action");
    await vi.waitFor(
      () => expect(byTestId("presentation-position")?.textContent).toBe("Slide 1 of 2"),
      { timeout: 50_000 },
    );
    dispose();
  }, 120_000);
});
