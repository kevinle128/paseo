// The React Native side of the native reader. It sends the file to the WebView runtime in chunks,
// forwards commands and turns the runtime's events into document events. It has no React, no
// timers of its own and no platform import, so a unit test drives it with a hand-made clock.
import { engineFailure } from "../engine-failure";
import { externalUrl } from "../office/links";
import { PreviewError } from "../preview-failure";
import { createEpubDeadlines, type EpubTimer } from "./epub-deadlines";
import type { EpubDocumentEvent } from "./epub-document-types";
import type { EpubLocation } from "./epub-protocol";
import type { EpubSurfaceLabels, EpubSurfacePalette } from "./surface/surface-types";
import {
  EPUB_RUNTIME_BASE_URL,
  EPUB_RUNTIME_CHUNK_BYTES,
  type EpubRuntimeCommand,
  type EpubRuntimeEvent,
} from "./runtime/messages";

export interface EpubHostSession {
  receive(event: EpubRuntimeEvent): void;
  /** Hands the runtime new labels and colours, for example after a theme switch. */
  update(labels: EpubSurfaceLabels, palette: EpubSurfacePalette): void;
  /** Sends a password and waits for the reply. */
  unlock(password: string): void;
  /** Shows a location; a chapter request (a new index) waits for its page, zoom and anchor do not. */
  show(location: EpubLocation, zoom: number, title?: string): void;
  /** The app went to the background or became inactive. */
  pause(): void;
  /** The app is active again. */
  resume(): void;
  /** Unmount or new bytes. */
  dispose(): void;
}

export interface EpubHostSessionInput {
  bytes: Uint8Array;
  /** Base64 text of one chunk of file bytes. */
  encodeChunk: (chunk: Uint8Array) => string;
  /** The labels and palette to hand the runtime once it is ready. */
  init: () => Extract<EpubRuntimeCommand, { type: "init" }>;
  send: (command: EpubRuntimeCommand) => void;
  emit: (event: EpubDocumentEvent) => void;
  openExternal: (url: string) => void;
  timer?: EpubTimer;
}

const ALLOWED_NAVIGATION = new Set([EPUB_RUNTIME_BASE_URL, "about:blank", "about:srcdoc"]);

/** The WebView may load its own document and the chapter frames, and nothing else. */
export function allowEpubRuntimeNavigation(url: string): boolean {
  return ALLOWED_NAVIGATION.has(url);
}

export function createEpubHostSession(input: EpubHostSessionInput): EpubHostSession {
  const { bytes } = input;
  const chunkCount = Math.ceil(bytes.byteLength / EPUB_RUNTIME_CHUNK_BYTES);
  let disposed = false;
  let paused = false;
  let started = false;
  let lastSent = -1;
  let keptAck: number | null = null;
  let requested: number | null = null;
  let awaitedPage: number | null = null;

  const deadlines = createEpubDeadlines({
    ...(input.timer ? { timer: input.timer } : {}),
    onTimeout: () => {
      if (disposed) return;
      input.emit({ type: "failure", failure: engineFailure(new PreviewError("timeout")) });
    },
  });
  // Nothing is sent before the runtime says it is ready; a missing `ready` ends in a failure.
  deadlines.arm("startup");

  function sendChunk(seq: number) {
    lastSent = seq;
    deadlines.arm("transfer");
    if (paused) deadlines.pause();
    input.send({
      type: "chunk",
      seq,
      data: input.encodeChunk(
        bytes.subarray(seq * EPUB_RUNTIME_CHUNK_BYTES, (seq + 1) * EPUB_RUNTIME_CHUNK_BYTES),
      ),
    });
  }

  function open() {
    deadlines.arm("open");
    if (paused) deadlines.pause();
    input.send({ type: "open" });
  }

  function afterAck(seq: number) {
    deadlines.clear();
    if (seq + 1 < chunkCount) sendChunk(seq + 1);
    else open();
  }

  function start() {
    input.send(input.init());
    deadlines.arm("transfer");
    if (paused) deadlines.pause();
    input.send({ type: "begin", size: bytes.byteLength });
    if (chunkCount > 0) sendChunk(0);
    else open();
  }

  return {
    receive(event) {
      if (disposed) return;
      switch (event.type) {
        case "ready":
          if (started) return;
          started = true;
          deadlines.clear();
          start();
          return;
        case "chunk-ack":
          if (event.seq !== lastSent) return;
          // Each acknowledgement is consumed once, so a repeated final one cannot send `open` again.
          lastSent = -1;
          if (paused) {
            deadlines.clear();
            keptAck = event.seq;
            return;
          }
          afterAck(event.seq);
          return;
        case "book":
          deadlines.clear();
          input.emit({ type: "book", book: event.book });
          return;
        case "page":
          if (event.index === awaitedPage) {
            awaitedPage = null;
            deadlines.clear();
          }
          input.emit({
            type: "page",
            index: event.index,
            title: event.title,
            failure: event.failure,
          });
          return;
        case "password":
          deadlines.clear();
          input.emit({ type: "password", incorrect: event.incorrect });
          return;
        case "error": {
          deadlines.clear();
          const { type: _type, ...failure } = event;
          input.emit({ type: "failure", failure });
          return;
        }
        case "navigate":
          input.emit({ type: "navigate", location: event.location });
          return;
        case "external": {
          // A link press that arrives as the app leaves the foreground opens nothing later.
          if (paused) return;
          const url = externalUrl(event.url);
          if (url) input.openExternal(url);
          return;
        }
      }
    },
    update(labels, palette) {
      // Before `ready` the runtime gets the current values in `init`.
      if (disposed || !started) return;
      input.send({ type: "init", labels, palette });
    },
    unlock(password) {
      if (disposed) return;
      deadlines.arm("unlock");
      if (paused) deadlines.pause();
      input.send({ type: "unlock", password });
    },
    show(location, zoom, title) {
      if (disposed) return;
      if (location.index !== requested) {
        requested = location.index;
        awaitedPage = location.index;
        deadlines.arm("page");
        if (paused) deadlines.pause();
      }
      input.send({
        type: "show",
        location,
        zoom,
        ...(title ? { title } : {}),
      });
    },
    pause() {
      if (disposed || paused) return;
      paused = true;
      deadlines.pause();
    },
    resume() {
      if (disposed || !paused) return;
      paused = false;
      if (keptAck !== null) {
        const seq = keptAck;
        keptAck = null;
        afterAck(seq);
        return;
      }
      deadlines.resume();
    },
    dispose() {
      disposed = true;
      keptAck = null;
      deadlines.dispose();
    },
  };
}
