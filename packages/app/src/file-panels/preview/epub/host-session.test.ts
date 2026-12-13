import { describe, expect, it } from "vitest";
import type { EpubTimer } from "./epub-deadlines";
import type { EpubDocumentEvent } from "./epub-document-types";
import {
  allowEpubRuntimeNavigation,
  createEpubHostSession,
  type EpubHostSession,
} from "./host-session";
import {
  EPUB_RUNTIME_CHUNK_BYTES,
  type EpubRuntimeCommand,
  type EpubRuntimeEvent,
} from "./runtime/messages";

const LABELS = {
  readAloud: "Read aloud",
  pauseNarration: "Pause narration",
  narrationFailed: "Could not play narration.",
  audioPreview: "Audio preview",
  videoPreview: "Video preview",
  closeMedia: "Close",
};
const PALETTE = {
  dark: false,
  foreground: "#111",
  muted: "#666",
  border: "#ccc",
  background: "#fff",
};
const BOOK = { first: 0, rtl: false, chapters: [{ linear: true }, { linear: true }], contents: [] };

function setup(byteLength = 1.2 * 1024 * 1024) {
  const bytes = new Uint8Array(byteLength).map((_, i) => i % 251);
  const pending = new Map<number, () => void>();
  let next = 0;
  const timer: EpubTimer = {
    start(_ms, fire) {
      const id = next++;
      pending.set(id, fire);
      return () => pending.delete(id);
    },
  };
  const sent: EpubRuntimeCommand[] = [];
  const emitted: EpubDocumentEvent[] = [];
  const opened: string[] = [];
  const session: EpubHostSession = createEpubHostSession({
    bytes,
    encodeChunk: (chunk) => Buffer.from(chunk).toString("base64"),
    init: () => ({ type: "init", labels: LABELS, palette: PALETTE }),
    send: (command) => sent.push(command),
    emit: (event) => emitted.push(event),
    openExternal: (url) => opened.push(url),
    timer,
  });
  const fire = () => {
    const [entry] = [...pending];
    if (!entry) throw new Error("no pending deadline");
    pending.delete(entry[0]);
    entry[1]();
  };
  const receive = (event: EpubRuntimeEvent) => session.receive(event);
  return { bytes, session, sent, emitted, opened, pending, fire, receive };
}

const types = (commands: EpubRuntimeCommand[]) => commands.map((command) => command.type);
const timeoutFailure = { type: "failure", failure: { code: "timeout" } };

describe("createEpubHostSession", () => {
  it("sends nothing before ready", () => {
    const { sent, receive } = setup();
    expect(sent).toEqual([]);
    receive({ type: "ready" });
    expect(types(sent)).toEqual(["init", "begin", "chunk"]);
  });

  it("sends every chunk once and in order, then open", () => {
    const { bytes, sent, receive } = setup();
    receive({ type: "ready" });
    receive({ type: "chunk-ack", seq: 0 });
    receive({ type: "chunk-ack", seq: 1 });
    receive({ type: "chunk-ack", seq: 1 });
    expect(types(sent)).toEqual(["init", "begin", "chunk", "chunk", "chunk"]);
    receive({ type: "chunk-ack", seq: 2 });
    receive({ type: "chunk-ack", seq: 2 });
    expect(types(sent).at(-1)).toBe("open");
    expect(types(sent).filter((type) => type === "open")).toHaveLength(1);
    const chunks = sent.filter((command) => command.type === "chunk");
    const decoded = Buffer.concat(
      chunks.map((command) => Buffer.from(command.type === "chunk" ? command.data : "", "base64")),
    );
    expect(decoded.equals(Buffer.from(bytes))).toBe(true);
    expect(chunks.map((command) => (command.type === "chunk" ? command.seq : -1))).toEqual([
      0, 1, 2,
    ]);
    expect(EPUB_RUNTIME_CHUNK_BYTES).toBe(512 * 1024);
  });

  it("drops every event after dispose", () => {
    const { session, sent, emitted, opened, pending, receive } = setup();
    receive({ type: "ready" });
    const before = sent.length;
    session.dispose();
    receive({ type: "chunk-ack", seq: 0 });
    receive({ type: "book", book: BOOK });
    receive({ type: "external", url: "https://example.com" });
    expect(sent).toHaveLength(before);
    expect(emitted).toEqual([]);
    expect(opened).toEqual([]);
    expect(pending.size).toBe(0);
  });

  it("holds the chunks and the deadline while paused", () => {
    const { session, sent, pending, receive } = setup();
    receive({ type: "ready" });
    session.pause();
    expect(pending.size).toBe(0);
    receive({ type: "chunk-ack", seq: 0 });
    expect(types(sent)).toEqual(["init", "begin", "chunk"]);
    expect(pending.size).toBe(0);
    session.resume();
    expect(types(sent)).toEqual(["init", "begin", "chunk", "chunk"]);
    expect(pending.size).toBe(1);
  });

  it("starts no running deadline when ready arrives while paused", () => {
    const { session, sent, emitted, pending, receive } = setup();
    session.pause();
    expect(pending.size).toBe(0);
    receive({ type: "ready" });
    expect(types(sent)).toEqual(["init", "begin", "chunk"]);
    expect(pending.size).toBe(0);
    receive({ type: "chunk-ack", seq: 0 });
    expect(pending.size).toBe(0);
    expect(emitted).toEqual([]);
    session.resume();
    expect(types(sent)).toEqual(["init", "begin", "chunk", "chunk"]);
    expect(pending.size).toBe(1);
  });

  it("sends new labels and colours once the runtime is ready", () => {
    const { session, sent, receive } = setup(100);
    const dark = { ...PALETTE, dark: true, background: "#000" };
    session.update(LABELS, dark);
    expect(sent).toEqual([]);
    receive({ type: "ready" });
    session.update({ ...LABELS, readAloud: "Lire" }, dark);
    expect(sent.at(-1)).toEqual({
      type: "init",
      labels: { ...LABELS, readAloud: "Lire" },
      palette: dark,
    });
  });

  it("opens an external link only while active", () => {
    const { session, opened, receive } = setup();
    receive({ type: "ready" });
    session.pause();
    receive({ type: "external", url: "https://example.com" });
    expect(opened).toEqual([]);
    session.resume();
    receive({ type: "external", url: "https://example.com" });
    receive({ type: "external", url: "javascript:alert(1)" });
    expect(opened).toEqual(["https://example.com/"]);
  });

  it("times out when ready never comes", () => {
    const { sent, emitted, fire } = setup();
    fire();
    expect(emitted).toMatchObject([timeoutFailure]);
    expect(sent).toEqual([]);
  });

  it("times out when a chunk is never acknowledged", () => {
    const { sent, emitted, fire, receive } = setup();
    receive({ type: "ready" });
    fire();
    expect(emitted).toMatchObject([timeoutFailure]);
    expect(types(sent)).toEqual(["init", "begin", "chunk"]);
  });

  it("times out when the book never opens after the last chunk", () => {
    const { emitted, fire, receive } = setup(100);
    receive({ type: "ready" });
    receive({ type: "chunk-ack", seq: 0 });
    fire();
    expect(emitted).toMatchObject([timeoutFailure]);
  });

  it("times out an unlock without a reply and clears it on a password reply", () => {
    const { session, emitted, pending, fire, receive } = setup(100);
    receive({ type: "ready" });
    receive({ type: "chunk-ack", seq: 0 });
    receive({ type: "password", incorrect: false });
    expect(pending.size).toBe(0);
    session.unlock("x");
    expect(pending.size).toBe(1);
    fire();
    expect(emitted.at(-1)).toMatchObject(timeoutFailure);
    session.unlock("y");
    receive({ type: "password", incorrect: true });
    expect(pending.size).toBe(0);
  });

  it("arms a page deadline only for a chapter request", () => {
    const { session, pending, receive, emitted, fire } = setup(100);
    receive({ type: "ready" });
    receive({ type: "chunk-ack", seq: 0 });
    receive({ type: "book", book: BOOK });
    session.show({ index: 0 }, 1);
    expect(pending.size).toBe(1);
    receive({ type: "page", index: 0 });
    expect(pending.size).toBe(0);
    session.show({ index: 0, anchor: "x" }, 1.5, "Title");
    session.show({ index: 0 }, 2);
    expect(pending.size).toBe(0);
    session.show({ index: 1 }, 2);
    expect(pending.size).toBe(1);
    receive({ type: "page", index: 0 });
    expect(pending.size).toBe(1);
    fire();
    expect(emitted.at(-1)).toMatchObject(timeoutFailure);
  });

  it("clears each deadline when its reply arrives", () => {
    const { session, pending, receive } = setup(100);
    receive({ type: "ready" });
    expect(pending.size).toBe(1);
    receive({ type: "chunk-ack", seq: 0 });
    expect(pending.size).toBe(1);
    receive({ type: "book", book: BOOK });
    expect(pending.size).toBe(0);
    session.show({ index: 0 }, 1);
    receive({ type: "page", index: 0 });
    expect(pending.size).toBe(0);
  });

  it("reports an error event as a failure", () => {
    const { emitted, receive } = setup(100);
    receive({ type: "ready" });
    receive({ type: "error", message: "zipUnreadable", code: "zipUnreadable" });
    expect(emitted).toEqual([
      { type: "failure", failure: { message: "zipUnreadable", code: "zipUnreadable" } },
    ]);
  });
});

describe("allowEpubRuntimeNavigation", () => {
  it.each([
    ["https://epub.invalid/", true],
    ["about:blank", true],
    ["about:srcdoc", true],
    ["https://epub.invalid/x", false],
    ["https://epub.invalid/#", false],
    ["file:///a", false],
    ["data:text/html,x", false],
    ["blob:https://epub.invalid/1", false],
    ["javascript:void(0)", false],
    ["https://example.com/", false],
  ])("%s -> %s", (url, allowed) => {
    expect(allowEpubRuntimeNavigation(url)).toBe(allowed);
  });
});
