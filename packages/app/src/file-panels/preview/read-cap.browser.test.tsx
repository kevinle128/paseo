import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useFileText, type PluginFile } from "@getpaseo/plugin/client";
import React, { act, useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { Text } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { formatFileSize } from "@/utils/format-file-size";
import { FileHandle } from "../file/handle";
import { InMemoryFileSession } from "../file/testing";
import { PreviewFailureView } from "./preview-chrome";
import { previewDownloadFailure, previewFailure } from "./preview-failure";
import { usePreviewReadCap } from "./read-cap";

const CAP = 10;

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;

/** A small panel in the shape of a format panel: Try again remounts the keyed body. */
function Panel({ file }: { file: PluginFile }) {
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return <PanelBody key={attempt} file={file} onRetry={retry} />;
}

function PanelBody({ file, onRetry }: { file: PluginFile; onRetry: () => void }) {
  const cap = usePreviewReadCap(file, CAP, "host");
  const text = useFileText(file, { maxBytes: cap.maxBytes });
  if (text.status === "loading") return <Text testID="panel-loading">Loading</Text>;
  if (text.status === "error") {
    const tooLarge = previewDownloadFailure(text.error);
    return (
      <PreviewFailureView
        failure={previewFailure(text.error, "fileLoadFailed")}
        onLoadAnyway={tooLarge ? cap.loadAnyway : undefined}
        onRetry={onRetry}
      />
    );
  }
  return <Text testID="panel-text">{text.text}</Text>;
}

function failureView(): HTMLElement | null {
  return container.querySelector('[data-testid="file-preview-failure"]');
}

function panelText(): string | null {
  return container.querySelector('[data-testid="panel-text"]')?.textContent ?? null;
}

async function mount(file: PluginFile) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <Panel file={file} />
        </I18nextProvider>
      </QueryClientProvider>,
    ),
  );
}

async function press(testID: string) {
  const button = container.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
  if (!button) throw new Error(`${testID} is not rendered`);
  await act(async () => button.click());
}

async function openFile(content: string) {
  const session = new InMemoryFileSession();
  session.put("notes.txt", content);
  const handle = new FileHandle(session, { cwd: "/repo", path: "notes.txt" }, "/repo/notes.txt");
  handle.setObserving(true);
  await vi.waitFor(() => expect(handle.getSnapshot().status).toBe("ready"));
  return { session, handle };
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  queryClient.clear();
  vi.unstubAllGlobals();
});

it("shows the size and Load anyway, then the file, and keeps it across a change and a remount", async () => {
  const { session, handle } = await openFile("x".repeat(20));

  await mount(handle.file);
  await vi.waitFor(() => expect(failureView()).not.toBeNull());
  expect(failureView()?.textContent).toContain("This file is too large to preview");
  expect(failureView()?.textContent).toContain(formatFileSize(20));
  expect(failureView()?.textContent).toContain("Load anyway");

  // The lifted read is held. The too-large view must be gone at once: the new cap shows loading
  // until its read settles.
  const releaseLifted = session.deferNextRead();
  await press("file-preview-failure-action");
  expect(failureView()).toBeNull();
  expect(session.reads.at(-1)?.maxBytes).toBe(Infinity);
  releaseLifted();
  await vi.waitFor(() => expect(panelText()).toBe("x".repeat(20)));

  // A change on disk reloads with no cap. While the reload is held the old text stays.
  const releaseChange = session.deferNextRead();
  act(() => session.put("notes.txt", "y".repeat(30)));
  await vi.waitFor(() => expect(session.reads.at(-1)?.maxBytes).toBe(Infinity));
  expect(panelText()).toBe("x".repeat(20));
  expect(failureView()).toBeNull();
  releaseChange();
  await vi.waitFor(() => expect(panelText()).toBe("y".repeat(30)));

  // A viewer that mounts again keeps the choice.
  await act(async () => root.render(null));
  await mount(handle.file);
  expect(failureView()).toBeNull();
  await vi.waitFor(() => expect(panelText()).toBe("y".repeat(30)));
  expect(failureView()).toBeNull();
  handle.dispose();
});

it("offers Try again, not Load anyway, for a missing file", async () => {
  const { session, handle } = await openFile("small");

  await mount(handle.file);
  await vi.waitFor(() => expect(panelText()).toBe("small"));
  act(() => session.remove("notes.txt"));
  await vi.waitFor(() => expect(failureView()).not.toBeNull());
  expect(failureView()?.textContent).toContain("Try again");
  expect(failureView()?.textContent).not.toContain("Load anyway");

  // Back on disk before the watcher reports it: only Try again reads it.
  session.put("notes.txt", "back", { silent: true });
  await press("file-preview-failure-action");
  await vi.waitFor(() => expect(panelText()).toBe("back"));
  handle.dispose();
});
