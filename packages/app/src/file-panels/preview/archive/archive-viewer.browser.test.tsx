// Ported from t3code (MIT), apps/web/src/components/files/AttachmentFilePreview.browser.test.tsx @ 5769aab5. See ../LICENSE.t3code
/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- the test host renders each case with its own handlers */
import React, { act, useCallback, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands, userEvent } from "vitest/browser";
import type { RecordedRequests } from "../../../../test-stubs/browser-request-recording";
import { i18n } from "@/i18n/i18next";
import { createPaneFocusContextValue, PaneFocusProvider } from "@/panels/pane-context";
import { PreviewDownloadButton } from "../download-button";
import { ArchiveViewer } from "./archive-viewer.web";
import { ARCHIVE_ENTRY_MAX_BYTES } from "../zip/bounded-zip";
import { tarBytes } from "./testing";

declare module "vitest/browser" {
  interface BrowserCommands {
    startRequestRecording(origin: string): Promise<void>;
    stopRequestRecording(): Promise<RecordedRequests>;
    blockRequests(fragment: string): Promise<void>;
    unblockRequests(): Promise<void>;
    fulfillNextRequest(pathname: string, body: string): Promise<void>;
  }
}

const encode = (value: string) => new TextEncoder().encode(value);

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  // A pane has a definite size; the table scrolls inside it.
  container.style.cssText = "display:flex;flex-direction:column;width:900px;height:700px";
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  // `blockRequests` throws while a block is active.
  await commands.unblockRequests();
});

const defaultDownload = <PreviewDownloadButton onPress={() => {}} />;

async function mountViewer(
  bytes: Uint8Array,
  name: string,
  attempt = 0,
  node?: ReactNode,
  onRetry: () => void = () => {},
) {
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <PaneFocusProvider
          value={createPaneFocusContextValue({ isWorkspaceFocused: true, isPaneFocused: true })}
        >
          <ArchiveViewer
            bytes={bytes}
            name={name}
            attempt={attempt}
            onRetry={onRetry}
            download={node ?? defaultDownload}
          />
        </PaneFocusProvider>
      </I18nextProvider>,
    ),
  );
}

/** Holds the Try again count the way the panel does, so Try again starts a new worker. */
function RetryingViewer({ bytes, name }: { bytes: Uint8Array; name: string }) {
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  return (
    <ArchiveViewer
      bytes={bytes}
      name={name}
      attempt={attempt}
      onRetry={retry}
      download={defaultDownload}
    />
  );
}

function rowButtons(): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[role="table"] [role="button"]')];
}

function rowNames(): string[] {
  return rowButtons().map((button) => button.textContent ?? "");
}

function header(label: string): HTMLElement {
  const button = container.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  if (!button) throw new Error(`${label} is not rendered`);
  return button;
}

function entryText(): string {
  return container.querySelector(".cm-content")?.textContent ?? "";
}

async function submitPassword(password: string) {
  const input = container.querySelector<HTMLElement>('[data-testid="file-preview-password-input"]');
  if (!input) throw new Error("The password field is not rendered");
  await userEvent.fill(input, password);
  await click(
    container.querySelector<HTMLElement>('[data-testid="file-preview-password-submit"]') ?? input,
  );
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
}

describe("the archive viewer", () => {
  it("an entry over the size cap shows its failure with Download and no Try again", async () => {
    const bytes = tarBytes([
      { path: "huge.txt", bytes: new Uint8Array(ARCHIVE_ENTRY_MAX_BYTES + 1).fill(97) },
    ]);
    await mountViewer(bytes, "huge.tar");

    await vi.waitFor(() => expect(rowNames()).toEqual(["huge.txt"]), { timeout: 10_000 });
    await click(rowButtons()[0]!);
    await vi.waitFor(
      () =>
        expect(container.querySelector('[data-testid="archive-viewer-failure"]')).not.toBeNull(),
      { timeout: 10_000 },
    );
    expect(container.querySelector('[data-testid="file-preview-download"]')).not.toBeNull();
    expect(container.textContent).not.toContain("Try again");
    await click(header("Back to archive"));
    await vi.waitFor(() => expect(rowNames()).toEqual(["huge.txt"]));
  });

  it("names archive folders whose paths have leading slashes, repeated slashes or ./", async () => {
    const bytes = tarBytes([
      { path: "/a//hello.txt", bytes: encode("nested hello") },
      { path: "a/hello.txt", bytes: encode("plain hello") },
      // `tar cf x.tar .` names every member from "./"; `tar cf x.tar a/./dot.txt` keeps the inner one.
      { path: "./a/./dot.ipynb", bytes: encode("dot hello") },
      // ...and starts with a directory member for the root itself, named ".".
      { path: ".", type: "5" },
      { path: "a/notes.rtf", bytes: encode("{\\rtf1 rtf hello}") },
    ]);
    await mountViewer(bytes, "paths.tar");

    await vi.waitFor(() => expect(rowNames()).toEqual(["a"]), { timeout: 10_000 });
    expect(container.querySelector('[role="table"]')?.getAttribute("aria-label")).toBe(
      "Archive entries",
    );
    await click(rowButtons()[0]!);
    await vi.waitFor(() =>
      expect(rowNames()).toEqual(["dot.ipynb", "hello.txt", "hello.txt", "notes.rtf"]),
    );

    await click(rowButtons()[1]!);
    await vi.waitFor(() => expect(entryText()).toContain("nested hello"), { timeout: 10_000 });
    await click(header("Back to archive"));
    await click(rowButtons()[2]!);
    await vi.waitFor(() => expect(entryText()).toContain("plain hello"), { timeout: 10_000 });
    await click(header("Back to archive"));
    await click(rowButtons()[0]!);
    await vi.waitFor(() => expect(entryText()).toContain("dot hello"), { timeout: 10_000 });
    await click(header("Back to archive"));
    await click(rowButtons()[3]!);
    await vi.waitFor(() => expect(entryText()).toContain("rtf hello"), { timeout: 10_000 });
    await click(header("Back to archive"));
    await vi.waitFor(() =>
      expect(rowNames()).toEqual(["dot.ipynb", "hello.txt", "hello.txt", "notes.rtf"]),
    );

    await click(header("Parent folder"));
    expect(header("Parent folder").getAttribute("aria-disabled")).toBe("true");
    expect(rowNames()).toEqual(["a"]);
  });

  it("opens untrusted names only as display text", async () => {
    const bytes = tarBytes([
      { path: "../escape.txt", bytes: encode("escape body") },
      { path: "/abs/root.txt", bytes: encode("root body") },
    ]);
    await mountViewer(bytes, "names.tar");

    await vi.waitFor(() => expect(rowNames()).toEqual(["..", "abs"]), { timeout: 10_000 });
    await click(rowButtons()[0]!);
    await vi.waitFor(() => expect(rowNames()).toEqual(["escape.txt"]));
    await click(rowButtons()[0]!);
    await vi.waitFor(() => expect(entryText()).toContain("escape body"), { timeout: 10_000 });
    expect(container.textContent).toContain("../escape.txt");
  });

  it("recovers with Try again after an entry request gets no answer", async () => {
    const bytes = tarBytes([
      { path: "a.txt", bytes: encode("first body") },
      { path: "b.txt", bytes: encode("second body") },
    ]);
    // A worker that stops answering is the one thing a real worker will not do on demand, so the
    // first entry request is dropped on its way in.
    // The viewer passes the transfer list as an array, which the typed overload does not name.
    const post = Worker.prototype.postMessage as (
      this: Worker,
      message: unknown,
      transfer?: unknown,
    ) => void;
    let dropped = false;
    vi.spyOn(Worker.prototype, "postMessage").mockImplementation(function (
      this: Worker,
      message: unknown,
      transfer?: unknown,
    ) {
      if (!dropped && (message as { type?: string }).type === "entry") {
        dropped = true;
        return;
      }
      post.call(this, message, transfer);
    });
    await act(async () =>
      root.render(
        <I18nextProvider i18n={i18n}>
          <PaneFocusProvider
            value={createPaneFocusContextValue({ isWorkspaceFocused: true, isPaneFocused: true })}
          >
            <RetryingViewer bytes={bytes} name="two.tar" />
          </PaneFocusProvider>
        </I18nextProvider>,
      ),
    );
    await vi.waitFor(() => expect(rowNames()).toEqual(["a.txt", "b.txt"]), { timeout: 10_000 });

    await click(rowButtons()[0]!);
    await vi.waitFor(
      () =>
        expect(container.querySelector('[data-testid="archive-viewer-failure"]')).not.toBeNull(),
      { timeout: 25_000 },
    );
    expect(container.textContent).toContain("Try again");

    await click(
      container.querySelector<HTMLElement>('[data-testid="archive-viewer-failure-action"]')!,
    );
    await vi.waitFor(() => expect(rowNames()).toEqual(["a.txt", "b.txt"]), { timeout: 10_000 });
    await click(rowButtons()[1]!);
    await vi.waitFor(() => expect(entryText()).toContain("second body"), { timeout: 10_000 });
    expect(dropped).toBe(true);
  }, 60_000);

  it("shows the failure with Download when the worker script is blocked, and lists on a new attempt", async () => {
    const bytes = tarBytes([{ path: "a.txt", bytes: encode("a") }]);
    await commands.blockRequests("/workers/archive.js");
    await mountViewer(bytes, "a.tar");

    await vi.waitFor(() =>
      expect(container.textContent).toContain("The preview engine could not be loaded"),
    );
    expect(container.querySelector('[data-testid="file-preview-download"]')).not.toBeNull();
    expect(container.querySelector('[role="table"]')).toBeNull();

    await commands.unblockRequests();
    await mountViewer(bytes, "a.tar", 1);
    await vi.waitFor(() => expect(rowNames()).toEqual(["a.txt"]), { timeout: 10_000 });
  });

  it("shows a coded failure with Download for bytes that are not an archive", async () => {
    await mountViewer(new Uint8Array(64).fill(7), "broken.zip");
    await vi.waitFor(() =>
      expect(container.textContent).toContain("This is not a readable ZIP archive."),
    );
    expect(container.querySelector('[data-testid="file-preview-download"]')).not.toBeNull();
  });

  it("asks for the password of an encrypted ZIP and lists it after the right one", async () => {
    const { Uint8ArrayWriter, TextReader, ZipWriter } =
      await import("@zip.js/zip.js/index-native.cjs");
    const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
    await writer.add("secret.txt", new TextReader("Unlocked ZIP"), { password: "open me" });
    const bytes = await writer.close();
    await mountViewer(bytes, "locked.zip");

    await vi.waitFor(() =>
      expect(container.querySelector('[data-testid="file-preview-password"]')).not.toBeNull(),
    );

    await submitPassword("wrong");
    await vi.waitFor(() => expect(container.textContent).toContain("The password is incorrect"));
    await submitPassword("open me");
    await vi.waitFor(() => expect(rowNames()).toEqual(["secret.txt"]), { timeout: 10_000 });
  });

  it("shows Try again when the worker stops while the password is asked for", async () => {
    const { Uint8ArrayWriter, TextReader, ZipWriter } =
      await import("@zip.js/zip.js/index-native.cjs");
    const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
    await writer.add("secret.txt", new TextReader("Unlocked ZIP"), { password: "open me" });
    const bytes = await writer.close();
    const workers: Worker[] = [];
    const Original = globalThis.Worker;
    class Recording extends Original {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        workers.push(this);
      }
    }
    vi.stubGlobal("Worker", Recording);
    const onRetry = vi.fn();
    await mountViewer(bytes, "locked.zip", 0, undefined, onRetry);
    await vi.waitFor(() =>
      expect(container.querySelector('[data-testid="file-preview-password"]')).not.toBeNull(),
    );

    await act(async () => workers[0]?.dispatchEvent(new Event("error")));
    expect(container.querySelector('[data-testid="file-preview-password"]')).toBeNull();
    const retry = [...container.querySelectorAll<HTMLElement>('[role="button"]')].find((button) =>
      button.textContent?.includes("Try again"),
    );
    if (!retry) throw new Error("Try again is not rendered");
    await click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);

    await mountViewer(bytes, "locked.zip", 1, undefined, onRetry);
    await vi.waitFor(() =>
      expect(container.querySelector('[data-testid="file-preview-password"]')).not.toBeNull(),
    );
    expect(workers).toHaveLength(2);
  });
});
