import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands } from "vitest/browser";
import type { RecordedRequests } from "../../../../../test-stubs/browser-request-recording";
import { epubRuntimeHtml } from "./html.gen";
import {
  EPUB_RUNTIME_CHUNK_BYTES,
  parseEpubRuntimeEvent,
  type EpubRuntimeCommand,
  type EpubRuntimeEvent,
} from "./messages";

declare module "vitest/browser" {
  interface BrowserCommands {
    startRequestRecording(origin: string): Promise<void>;
    stopRequestRecording(): Promise<RecordedRequests>;
  }
}

const labels = {
  readAloud: "Read aloud",
  pauseNarration: "Pause narration",
  narrationFailed: "Could not play narration.",
  audioPreview: "Audio preview",
  videoPreview: "Video preview",
  closeMedia: "Close",
};
const palette = {
  dark: false,
  foreground: "#111",
  muted: "#666",
  border: "#ccc",
  background: "#fff",
};

interface Runtime {
  frame: HTMLIFrameElement;
  events: EpubRuntimeEvent[];
  send(command: EpubRuntimeCommand): void;
  next<T extends EpubRuntimeEvent["type"]>(
    type: T,
  ): Promise<Extract<EpubRuntimeEvent, { type: T }>>;
}

const mounted: HTMLIFrameElement[] = [];
let recording = false;

beforeEach(async () => {
  await commands.startRequestRecording(location.origin);
  recording = true;
});

afterEach(async () => {
  for (const frame of mounted.splice(0)) frame.remove();
  if (recording) await commands.stopRequestRecording().catch(() => null);
  recording = false;
});

async function mountRuntime(): Promise<Runtime> {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
  frame.style.width = "480px";
  frame.style.height = "480px";
  const events: EpubRuntimeEvent[] = [];
  const waiting: (() => void)[] = [];
  window.addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow) return;
    const parsed = parseEpubRuntimeEvent(event.data);
    if (!parsed) return;
    events.push(parsed);
    for (const wake of waiting.splice(0)) wake();
  });
  frame.srcdoc = epubRuntimeHtml;
  document.body.append(frame);
  mounted.push(frame);
  const runtime: Runtime = {
    frame,
    events,
    send: (command) => frame.contentWindow?.postMessage(command, "*"),
    next: (type) =>
      vi.waitFor(
        () => {
          const found = events.find((event) => event.type === type);
          if (!found) throw new Error(`waiting for ${type}`);
          events.splice(events.indexOf(found), 1);
          return found as never;
        },
        { timeout: 20_000, interval: 20 },
      ),
  };
  await runtime.next("ready");
  return runtime;
}

function base64(bytes: Uint8Array) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(text);
}

async function sendBook(runtime: Runtime, bytes: Uint8Array) {
  runtime.send({ type: "init", labels, palette });
  runtime.send({ type: "begin", size: bytes.length });
  let acks = 0;
  for (let at = 0; at < bytes.length; at += EPUB_RUNTIME_CHUNK_BYTES) {
    runtime.send({
      type: "chunk",
      seq: acks,
      data: base64(bytes.subarray(at, at + EPUB_RUNTIME_CHUNK_BYTES)),
    });
    expect((await runtime.next("chunk-ack")).seq).toBe(acks);
    acks += 1;
  }
  runtime.send({ type: "open" });
  return acks;
}

async function png() {
  const canvas = new OffscreenCanvas(2, 2);
  canvas.getContext("2d");
  return new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
}

async function book(chapters: string[], extra: (zip: JSZip) => void = () => {}) {
  const zip = new JSZip();
  zip.file(
    "META-INF/container.xml",
    '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
  );
  zip.file(
    "book.opf",
    `<package><manifest>${chapters
      .map((_, i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`)
      .join(
        "",
      )}</manifest><spine>${chapters.map((_, i) => `<itemref idref="c${i}"/>`).join("")}</spine></package>`,
  );
  chapters.forEach((body, i) => zip.file(`c${i}.xhtml`, `<html><body>${body}</body></html>`));
  extra(zip);
  return zip.generateAsync({ type: "uint8array", compression: "STORE" });
}

function chapterFrame(runtime: Runtime): HTMLIFrameElement {
  const found = runtime.frame.contentDocument?.querySelector("iframe");
  if (!found) throw new Error("no chapter frame");
  return found;
}

// The runtime posts `page` before React commits the frame, and `srcdoc` replaces the frame's first
// document: wait for the frame and the document that holds the chapter text.
async function loadedChapter(runtime: Runtime, text: string) {
  return vi.waitFor(() => {
    const frame = chapterFrame(runtime);
    const doc = frame.contentDocument;
    expect(doc?.body?.textContent).toContain(text);
    return { frame, doc: doc! };
  });
}

async function show(runtime: Runtime, index: number, anchor?: string) {
  runtime.send({
    type: "show",
    location: anchor ? { index, anchor } : { index },
    zoom: 1,
    title: "Book",
  });
  return runtime.next("page");
}

describe("the EPUB runtime page", () => {
  it("opens a book sent in chunks and shows its first chapter", async () => {
    const dot = await png();
    const bytes = await book(
      ['<p>First words</p><img src="dot.png" alt="dot"/>', "<p>Second</p>"],
      (zip) => {
        zip.file("dot.png", dot);
        zip.file("pad.bin", new Uint8Array(1.2 * 1024 * 1024));
      },
    );
    const runtime = await mountRuntime();
    expect(await sendBook(runtime, bytes)).toBe(3);
    expect((await runtime.next("book")).book.chapters).toHaveLength(2);
    const page = await show(runtime, 0);
    expect(page.failure).toBeUndefined();
    const { frame, doc } = await loadedChapter(runtime, "First words");
    expect(frame.getAttribute("sandbox")).toBe("allow-same-origin");
    const image = doc.querySelector("img")!;
    await vi.waitFor(() => expect(image.naturalWidth).toBe(2));
    const policy = runtime.frame.contentDocument!.querySelector(
      'meta[http-equiv="Content-Security-Policy"]',
    );
    expect(policy?.getAttribute("content")).toContain("default-src 'none'; frame-src about:");
  });

  it("reports navigate for an in-book link and nothing for an untrusted external click", async () => {
    const bytes = await book([
      '<p>One</p><a href="c1.xhtml#end">Next</a> <a href="https://example.com/x">Site</a>',
      '<p id="end">Two</p>',
    ]);
    const runtime = await mountRuntime();
    await sendBook(runtime, bytes);
    await runtime.next("book");
    await show(runtime, 0);
    const { frame } = await loadedChapter(runtime, "One");
    await vi.waitFor(() => expect(frame.hasAttribute("inert")).toBe(false));
    const links = Array.from(frame.contentDocument!.querySelectorAll("a"));
    links.find((link) => link.textContent === "Site")!.click();
    links.find((link) => link.textContent === "Next")!.click();
    expect((await runtime.next("navigate")).location).toEqual({ index: 1, anchor: "end" });
    expect(runtime.events.some((event) => event.type === "external")).toBe(false);
  });

  it("keeps a chapter free of script and requests", async () => {
    const bytes = await book([
      '<p>Plain</p><script>top.postMessage("ran","*")</script><img src="https://example.com/t.png"/><style>@import "https://example.com/s.css";</style>',
    ]);
    const ran: unknown[] = [];
    const listen = (event: MessageEvent) => {
      if (event.data === "ran") ran.push(event.data);
    };
    window.addEventListener("message", listen);
    try {
      const runtime = await mountRuntime();
      await sendBook(runtime, bytes);
      await runtime.next("book");
      await show(runtime, 0);
      const { doc } = await loadedChapter(runtime, "Plain");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(doc.querySelector("script")).toBeNull();
      expect(doc.documentElement.outerHTML).not.toContain("example.com");
      expect(ran).toEqual([]);
      const recorded = await commands.stopRequestRecording();
      recording = false;
      expect(
        [...recorded.external, ...recorded.sameOrigin].some((url) => url.includes("example.com")),
      ).toBe(false);
    } finally {
      window.removeEventListener("message", listen);
    }
  });

  it("asks for a password, refuses a wrong one and opens with the right one", async () => {
    const { Uint8ArrayWriter, TextReader, ZipWriter } =
      await import("@zip.js/zip.js/index-native.cjs");
    const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
    const entries: [string, string][] = [
      [
        "META-INF/container.xml",
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      ],
      [
        "book.opf",
        '<package><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>',
      ],
      ["a.xhtml", "<html><body><p>Unlocked words</p></body></html>"],
    ];
    for (const [name, content] of entries) {
      await writer.add(name, new TextReader(content), { password: "open me" });
    }
    const bytes = new Uint8Array(await writer.close());
    const runtime = await mountRuntime();
    await sendBook(runtime, bytes);
    expect(await runtime.next("password")).toEqual({ type: "password", incorrect: false });
    runtime.send({ type: "unlock", password: "wrong" });
    expect(await runtime.next("password")).toEqual({ type: "password", incorrect: true });
    runtime.send({ type: "unlock", password: "open me" });
    expect((await runtime.next("book")).book.chapters).toHaveLength(1);
  });
});
