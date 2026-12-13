/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- the test host renders each case with its own handlers */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PluginFile } from "@getpaseo/plugin/client";
import JSZip from "jszip";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { createPaneFocusContextValue, PaneFocusProvider } from "@/panels/pane-context";
import { FileHandle } from "../../file/handle";
import { InMemoryFileSession } from "../../file/testing";
import { ZipArchivePreview } from "./zip-archive-view";

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;

beforeEach(() => {
  // A headless page never reports window focus, and the parse waits for it. The real visibility
  // hook runs; only the browser's focus answer is set, followed by the focus event a user causes.
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  window.dispatchEvent(new Event("focus"));
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:900px;height:700px";
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function byTestId(id: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
}

function openFile(
  name: string,
  bytes: Uint8Array,
): { session: InMemoryFileSession; file: PluginFile; dispose: () => void } {
  const session = new InMemoryFileSession();
  session.put(name, bytes, { silent: true });
  const handle = new FileHandle(session, { cwd: "/repo", path: name }, `/repo/${name}`);
  handle.setObserving(true);
  return { session, file: handle.file, dispose: () => handle.dispose() };
}

async function mountPreview(file: PluginFile, cap: number) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <PaneFocusProvider
            value={createPaneFocusContextValue({ isWorkspaceFocused: true, isPaneFocused: true })}
          >
            <ZipArchivePreview file={file} hostId="remote-host" cap={cap} onDownload={() => {}} />
          </PaneFocusProvider>
        </I18nextProvider>
      </QueryClientProvider>,
    ),
  );
}

describe("the ZIP archive view", () => {
  it("Try again after a read error reads the file again and lists it", async () => {
    const bytes = await new JSZip()
      .file("recovered.txt", "ok")
      .generateAsync({ type: "uint8array", compression: "STORE" });
    const { session, file, dispose } = openFile("bundle.zip", bytes);
    session.failNextRead("read failed");

    await mountPreview(file, 50 * 1024 * 1024);
    await vi.waitFor(() => expect(byTestId("archive-file-preview-failure")).not.toBeNull());
    const readsBefore = session.reads.length;

    await act(async () => byTestId("archive-file-preview-failure-action")?.click());
    await vi.waitFor(
      () => expect(container.querySelector('[aria-label="recovered.txt"]')).not.toBeNull(),
      { timeout: 10_000 },
    );
    expect(session.reads.length).toBeGreaterThan(readsBefore);
    dispose();
  });
});
