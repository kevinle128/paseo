/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- the test host renders each case with its own handlers */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PluginFile } from "@getpaseo/plugin/client";
import JSZip from "jszip";
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { createPaneFocusContextValue, PaneFocusProvider } from "@/panels/pane-context";
import { FileHandle } from "../../file/handle";
import { InMemoryFileSession } from "../../file/testing";
import { ArchivePreview } from "./archive-panel.web";

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;

beforeEach(() => {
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
});

async function mount(node: ReactNode) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <PaneFocusProvider
            value={createPaneFocusContextValue({ isWorkspaceFocused: true, isPaneFocused: true })}
          >
            {node}
          </PaneFocusProvider>
        </I18nextProvider>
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

function rowNames(): string[] {
  return [...container.querySelectorAll('[role="table"] [role="button"]')].map(
    (row) => row.textContent ?? "",
  );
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

function mountPreview(file: PluginFile, cap: number) {
  return mount(<ArchivePreview file={file} hostId="remote-host" cap={cap} onDownload={() => {}} />);
}

async function zipWith(name: string, text: string): Promise<Uint8Array> {
  return new JSZip().file(name, text).generateAsync({ type: "uint8array", compression: "STORE" });
}

describe("the archive panel", () => {
  it("a failed read shows Try again, and Try again lists the archive", async () => {
    const { session, file, dispose } = openFile("bundle.zip", await zipWith("recovered.txt", "ok"));
    session.failNextRead("read failed");

    await mountPreview(file, 50 * 1024 * 1024);
    await vi.waitFor(() => expect(byTestId("archive-file-preview-failure")).not.toBeNull());
    expect(byTestId("archive-file-preview-failure")?.textContent).toContain("Try again");
    expect(byTestId("file-preview-download")).not.toBeNull();

    await press("archive-file-preview-failure-action");
    await vi.waitFor(() => expect(rowNames()).toEqual(["recovered.txt"]), { timeout: 10_000 });
    dispose();
  });

  it("a file over the cap waits for Load anyway, then lists", async () => {
    const { session, file, dispose } = openFile(
      "big.zip",
      await zipWith("big.txt", "x".repeat(2048)),
    );

    await mountPreview(file, 1024);
    await vi.waitFor(() => expect(byTestId("archive-file-preview-failure")).not.toBeNull());
    const failure = byTestId("archive-file-preview-failure");
    expect(failure?.textContent).toContain("Load anyway");
    expect(failure?.textContent).toMatch(/\d/);
    expect(byTestId("file-preview-download")).not.toBeNull();
    expect(container.querySelector('[role="table"]')).toBeNull();
    // The handle refuses from the stat size, before any request goes to the host.
    expect(session.reads).toHaveLength(0);

    await press("archive-file-preview-failure-action");
    await vi.waitFor(() => expect(rowNames()).toEqual(["big.txt"]), { timeout: 10_000 });
    expect(session.reads).toHaveLength(1);
    dispose();
  });

  it("an archive the worker cannot read still offers Download beside Try again", async () => {
    const { file, dispose } = openFile("broken.zip", new Uint8Array(64).fill(7));

    await mountPreview(file, 50 * 1024 * 1024);
    await vi.waitFor(() =>
      expect(container.textContent).toContain("This is not a readable ZIP archive."),
    );
    expect(byTestId("file-preview-download")).not.toBeNull();
    expect(container.textContent).toContain("Try again");
    dispose();
  });
});
