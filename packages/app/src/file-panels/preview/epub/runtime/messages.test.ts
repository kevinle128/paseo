import { describe, expect, it } from "vitest";
import { parseEpubRuntimeCommand, parseEpubRuntimeEvent } from "./messages";

const roundTrip = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

describe("runtime events", () => {
  it("accepts a page with no title and no failure after a JSON round trip", () => {
    const event = { type: "page", index: 2, title: undefined, failure: undefined } as const;
    expect(parseEpubRuntimeEvent(roundTrip(event))).toEqual({ type: "page", index: 2 });
  });

  it("accepts a page with a failure", () => {
    const event = {
      type: "page",
      index: 1,
      failure: { message: "xmlInvalid", code: "xmlInvalid" },
    };
    expect(parseEpubRuntimeEvent(roundTrip(event))).toEqual(event);
  });

  it("accepts a book whose first chapter has no title", () => {
    const book = {
      first: 0,
      rtl: false,
      chapters: [
        { title: undefined, linear: true },
        { title: "Two", linear: true },
      ],
      contents: [{ index: 1, anchor: "x", title: "Two" }],
    };
    expect(parseEpubRuntimeEvent(roundTrip({ type: "book", book }))).toEqual({
      type: "book",
      book: JSON.parse(JSON.stringify(book)),
    });
  });

  it("rejects wrong field types and unknown events", () => {
    expect(parseEpubRuntimeEvent({ type: "page", index: 0, title: 3 })).toBeNull();
    expect(
      parseEpubRuntimeEvent({ type: "page", index: 0, failure: { code: "nope", message: "m" } }),
    ).toBeNull();
    expect(parseEpubRuntimeEvent({ type: "chunk-ack", seq: "1" })).toBeNull();
    expect(parseEpubRuntimeEvent({ type: "unknown" })).toBeNull();
    expect(parseEpubRuntimeEvent("ready")).toBeNull();
  });

  it("keeps the code and size of an error", () => {
    const event = {
      type: "error",
      message: "documentTooLarge",
      code: "documentTooLarge",
      sizeBytes: 5,
    };
    expect(parseEpubRuntimeEvent(roundTrip(event))).toEqual(event);
  });
});

describe("runtime commands", () => {
  it("accepts a show command with no title after a JSON round trip", () => {
    const command = { type: "show", location: { index: 1 }, zoom: 1.5, title: undefined };
    expect(parseEpubRuntimeCommand(roundTrip(command))).toEqual({
      type: "show",
      location: { index: 1 },
      zoom: 1.5,
    });
  });

  it("accepts an init command again after a theme change and rejects a partial one", () => {
    const labels = {
      readAloud: "a",
      pauseNarration: "b",
      narrationFailed: "c",
      audioPreview: "d",
      videoPreview: "e",
      closeMedia: "f",
    };
    const palette = {
      dark: true,
      foreground: "#fff",
      muted: "#aaa",
      border: "#333",
      background: "#000",
    };
    const command = { type: "init", labels, palette };
    expect(parseEpubRuntimeCommand(roundTrip(command))).toEqual(command);
    expect(parseEpubRuntimeCommand({ type: "init", labels, palette: { dark: true } })).toBeNull();
  });

  it("rejects a chunk with numeric data and an unknown command", () => {
    expect(parseEpubRuntimeCommand({ type: "chunk", seq: 0, data: 5 })).toBeNull();
    expect(parseEpubRuntimeCommand({ type: "wipe" })).toBeNull();
    expect(parseEpubRuntimeCommand({ type: "begin", size: -1 })).toBeNull();
  });
});
