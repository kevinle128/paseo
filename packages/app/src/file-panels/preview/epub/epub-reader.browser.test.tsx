/* oxlint-disable max-nested-callbacks, react-perf/jsx-no-new-function-as-prop -- polling an assertion inside a test inside its suite nests four callbacks; each case renders the panel with its own handlers */
import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import JSZip from "jszip";
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { commands, userEvent } from "vitest/browser";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import type { RecordedRequests } from "../../../../test-stubs/browser-request-recording";
import { FileHandle } from "../../file/handle";
import { InMemoryFileSession } from "../../file/testing";
import { EpubPreview } from "./epub-panel";

declare module "vitest/browser" {
  interface BrowserCommands {
    startRequestRecording(origin: string): Promise<void>;
    stopRequestRecording(): Promise<RecordedRequests>;
    blockRequests(fragment: string): Promise<void>;
    unblockRequests(): Promise<void>;
  }
}

const PATH = "book.epub";

const CONTAINER = '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>';
const NAV = `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="c1.xhtml">Opening</a></li><li><a href="c2.xhtml">Middle</a></li><li><a href="c3.xhtml">End</a></li></ol></nav></body></html>`;

interface BookOptions {
  chapters?: string[];
  extra?: (zip: JSZip) => void;
  pad?: number;
}

async function book(options: BookOptions = {}): Promise<Uint8Array> {
  const chapters = options.chapters ?? [
    '<p>Chapter one text</p><a href="c3.xhtml#tail">Jump</a> <a href="https://example.com/x">Site</a>',
    "<p>Chapter two text</p>",
    '<p>Chapter three text</p><p id="tail">Tail</p>',
  ];
  const zip = new JSZip();
  zip.file("META-INF/container.xml", CONTAINER);
  zip.file(
    "book.opf",
    `<package><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${chapters
      .map((_, i) => `<item id="c${i}" href="c${i + 1}.xhtml" media-type="application/xhtml+xml"/>`)
      .join(
        "",
      )}</manifest><spine>${chapters.map((_, i) => `<itemref idref="c${i}"/>`).join("")}</spine></package>`,
  );
  zip.file("nav.xhtml", NAV);
  chapters.forEach((body, i) => zip.file(`c${i + 1}.xhtml`, `<html><body>${body}</body></html>`));
  options.extra?.(zip);
  if (options.pad) zip.file("pad.bin", new Uint8Array(options.pad), { compression: "STORE" });
  return zip.generateAsync({ type: "uint8array" });
}

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;
let handle: FileHandle | null = null;
let session: InMemoryFileSession;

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
  await commands.stopRequestRecording().catch(() => undefined);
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
        <I18nextProvider i18n={i18n}>
          <CoreRegistriesProvider>
            <PortalProvider>{node}</PortalProvider>
          </CoreRegistriesProvider>
        </I18nextProvider>
      </QueryClientProvider>,
    ),
  );
}

async function openBook(
  bytes: Uint8Array,
  cap = 50 * 1024 * 1024,
  onDownload: () => void = () => {},
) {
  session = new InMemoryFileSession();
  session.put(PATH, bytes, { silent: true });
  const opened = new FileHandle(session, { cwd: "/repo", path: PATH }, `/repo/${PATH}`);
  opened.setObserving(true);
  handle = opened;
  await mount(
    <EpubPreview file={opened.file} hostId="remote-host" cap={cap} download={onDownload} />,
  );
}

const byTestId = (testID: string) =>
  container.querySelector<HTMLElement>(`[data-testid="${testID}"]`);

async function press(testID: string) {
  const element = byTestId(testID);
  if (!element) throw new Error(`${testID} is not rendered`);
  await act(async () => element.click());
}

const frame = () => container.querySelector("iframe");
const frameBody = () => frame()?.contentDocument?.body?.textContent ?? "";

async function pressByLabel(label: string) {
  const button = container.querySelector<HTMLElement>(`[aria-label="${label}"]`);
  if (!button) throw new Error(`no button labelled ${label}`);
  await act(async () => button.click());
}

async function waitForChapter(text: string) {
  await vi.waitFor(() => expect(frameBody()).toContain(text), { timeout: 30_000 });
  // The frame is closed to input until its handler is registered.
  await vi.waitFor(() => expect(frame()?.hasAttribute("inert")).toBe(false), { timeout: 30_000 });
}

describe("EPUB panel", () => {
  test("shows the first chapter and moves by picker, Next and a link", async () => {
    await openBook(await book());
    await waitForChapter("Chapter one text");
    expect(container.textContent).toContain("Chapter 1 of 3");
    expect(frame()?.getAttribute("title")).toBe("book.epub: Opening");

    await pressByLabel("Next chapter");
    await waitForChapter("Chapter two text");
    expect(container.textContent).toContain("Chapter 2 of 3");

    await press("epub-chapter-picker");
    // The list opens in a portal outside the panel.
    const option = () =>
      document.querySelector<HTMLElement>('[data-testid="epub-chapter-option-2"]');
    await vi.waitFor(() => expect(option()).not.toBeNull());
    await act(async () => option()!.click());
    await waitForChapter("Chapter three text");

    await pressByLabel("Previous chapter");
    await pressByLabel("Previous chapter");
    await waitForChapter("Chapter one text");
    const jump = Array.from(frame()!.contentDocument!.querySelectorAll("a")).find(
      (link) => link.textContent === "Jump",
    )!;
    await act(async () => jump.click());
    await waitForChapter("Chapter three text");
    expect(container.textContent).toContain("Chapter 3 of 3");
  }, 90_000);

  test("keeps the chapter sandboxed and offline", async () => {
    await commands.startRequestRecording(location.origin);
    const bytes = await book({
      chapters: [
        '<p onclick="x()">Plain words</p><script>parent.postMessage("ran","*")</script><img src="https://example.com/t.png"/><style>@import "https://example.com/s.css";</style>',
      ],
    });
    await openBook(bytes);
    await waitForChapter("Plain words");
    const target = frame()!;
    expect(target.getAttribute("sandbox")).toBe("allow-same-origin");
    const doc = target.contentDocument!;
    expect(doc.querySelector("script")).toBeNull();
    expect(doc.querySelector("[onclick]")).toBeNull();
    expect(doc.documentElement.outerHTML).not.toContain("example.com");
    const recorded = await commands.stopRequestRecording();
    expect(recorded.external.some((url) => url.includes("example.com"))).toBe(false);
  }, 60_000);

  test("a chapter that renames its own document properties keeps the reader working", async () => {
    const clobber =
      '<img name="defaultView" src="local.png"><img name="querySelectorAll"><img name="getElementById"><img name="body"><img name="documentElement"><img name="onclick"><form id="f" name="g"><input name="classList"><input name="scrollIntoView"></form><p>Own words</p><a href="c1.xhtml#f">Same chapter</a><a href="c2.xhtml">Next one</a>';
    await openBook(await book({ chapters: [clobber, "<p>Second words</p>"] }));
    await waitForChapter("Own words");
    const doc = frame()!.contentDocument!;
    const link = Array.from(doc.querySelectorAll("a")).find((a) => a.textContent === "Next one")!;
    await act(async () => link.click());
    await waitForChapter("Second words");
  }, 60_000);

  test("zoom changes the reading size", async () => {
    await openBook(await book());
    await waitForChapter("Chapter one text");
    await pressByLabel("Increase reading size");
    await pressByLabel("Increase reading size");
    expect(container.textContent).toContain("150%");
    expect(frame()!.contentDocument!.documentElement.style.getPropertyValue("zoom")).toBe("1.5");
    await pressByLabel("Reset reading size");
    expect(container.textContent).toContain("100%");
    expect(
      container.querySelector('[aria-label="Reset reading size"]')?.getAttribute("aria-disabled"),
    ).toBe("true");
  }, 60_000);

  test("a password book shows the form, refuses a wrong password, opens with the right one", async () => {
    const { Uint8ArrayWriter, TextReader, ZipWriter } =
      await import("@zip.js/zip.js/index-native.cjs");
    const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
    const entries: [string, string][] = [
      ["META-INF/container.xml", CONTAINER],
      [
        "book.opf",
        '<package><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
      ],
      ["a.xhtml", "<html><body><p>Unlocked words</p></body></html>"],
    ];
    for (const [name, content] of entries) {
      await writer.add(name, new TextReader(content), { password: "open me" });
    }
    await openBook(new Uint8Array(await writer.close()));
    await vi.waitFor(() => expect(byTestId("file-preview-password-input")).not.toBeNull(), {
      timeout: 30_000,
    });
    await userEvent.fill(byTestId("file-preview-password-input")!, "wrong");
    await press("file-preview-password-submit");
    await vi.waitFor(() =>
      expect(byTestId("file-preview-password")?.textContent).toContain("The password is incorrect"),
    );
    await userEvent.fill(byTestId("file-preview-password-input")!, "open me");
    await press("file-preview-password-submit");
    await waitForChapter("Unlocked words");
  }, 60_000);

  test("a file over the cap waits for Load anyway, then shows the book", async () => {
    await openBook(await book({ pad: 2048 }), 1024);
    await vi.waitFor(() => expect(byTestId("file-preview-failure")).not.toBeNull());
    expect(byTestId("file-preview-failure")?.textContent).toContain(
      "This file is too large to preview",
    );
    expect(byTestId("file-preview-failure-action")?.textContent).toBe("Load anyway");
    expect(byTestId("file-preview-download")).not.toBeNull();
    expect(frame()).toBeNull();
    expect(session.reads).toHaveLength(0);
    await press("file-preview-failure-action");
    await waitForChapter("Chapter one text");
    expect(session.reads).toHaveLength(1);
  }, 60_000);

  test("a damaged file shows the failure with Try again and Download; Try again opens the fixed file", async () => {
    let downloads = 0;
    await openBook(new TextEncoder().encode("not a zip"), 50 * 1024 * 1024, () => {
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

    session.put(PATH, await book(), { silent: true });
    await press("file-preview-failure-action");
    await waitForChapter("Chapter one text");
  }, 60_000);

  test("a blocked worker shows Try again and Try again opens the book", async () => {
    await commands.blockRequests("workers/epub.js");
    await openBook(await book());
    await vi.waitFor(() => expect(byTestId("file-preview-failure")).not.toBeNull(), {
      timeout: 30_000,
    });
    expect(byTestId("file-preview-failure")?.textContent).toContain(
      "The preview engine could not be loaded",
    );
    await commands.unblockRequests();
    await press("file-preview-failure-action");
    await waitForChapter("Chapter one text");
  }, 60_000);

  test("a chapter that cannot be rendered shows the failure with Download", async () => {
    const bytes = await book({
      chapters: ["<p>Fine chapter</p>"],
      extra: (zip) => {
        // An image chapter whose SVG is not well formed fails for good; invalid XHTML would recover.
        zip.file(
          "book.opf",
          `<package><manifest><item id="c0" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c1" href="bad.svg" media-type="image/svg+xml"/></manifest><spine><itemref idref="c0"/><itemref idref="c1"/></spine></package>`,
        );
        zip.file("bad.svg", '<svg xmlns="http://www.w3.org/2000/svg"><g></svg>');
      },
    });
    await openBook(bytes);
    await waitForChapter("Fine chapter");
    await pressByLabel("Next chapter");
    await vi.waitFor(() => expect(container.textContent).toContain("No preview for this file"), {
      timeout: 30_000,
    });
    expect(byTestId("file-preview-download")).not.toBeNull();
    await pressByLabel("Previous chapter");
    await waitForChapter("Fine chapter");
  }, 60_000);

  test("a narration that cannot play shows the error and keeps Read aloud", async () => {
    const bytes = await book({
      chapters: ['<p id="p1">The first passage.</p>'],
      extra: (zip) => {
        zip.file("audio.wav", new Uint8Array(64).fill(0xff));
        zip.file(
          "overlay.smil",
          '<smil xmlns="http://www.w3.org/ns/SMIL"><body><par><text src="c1.xhtml#p1"/><audio src="audio.wav" clipBegin="0s" clipEnd="1s"/></par></body></smil>',
        );
        zip.file(
          "book.opf",
          `<package><manifest><item id="c0" href="c1.xhtml" media-type="application/xhtml+xml" media-overlay="o"/><item id="o" href="overlay.smil" media-type="application/smil+xml"/><item id="a" href="audio.wav" media-type="audio/wav"/></manifest><spine><itemref idref="c0"/></spine></package>`,
        );
      },
    });
    await openBook(bytes);
    await waitForChapter("The first passage.");
    const button = await vi.waitFor(() => {
      const found = Array.from(container.querySelectorAll("button")).find(
        (item) => item.textContent === "Read aloud",
      );
      if (!found) throw new Error("no Read aloud button");
      return found;
    });
    await userEvent.click(button);
    await vi.waitFor(() => expect(container.textContent).toContain("Could not play narration."));
    expect(
      Array.from(container.querySelectorAll("button")).some(
        (item) => item.textContent === "Read aloud",
      ),
    ).toBe(true);
  }, 60_000);

  test("a link tapped before the chapter loads does not replace the preview", async () => {
    await openBook(await book({ chapters: ['<p>Stay here</p><a href="#">Top</a>'] }));
    // Press every link the moment the chapter document has one, then read the frame once it settles.
    const clicked = vi.waitFor(
      () => {
        const links = frame()?.contentDocument?.querySelectorAll("a") ?? [];
        if (links.length === 0) throw new Error("waiting for a link");
        for (const link of links)
          link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      },
      { timeout: 30_000, interval: 1 },
    );
    await clicked;
    await waitForChapter("Stay here");
    expect(frame()?.contentWindow?.location.href).toBe("about:srcdoc");
  }, 60_000);
});
