/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- the page renders one frame and re-renders it only on a command */
// The page that runs inside the native WebView. It holds one open book: React Native sends the
// file in chunks and then commands, and the page answers with events.
import { createRoot } from "react-dom/client";
import type { EpubBook, EpubLocation, EpubPage } from "../epub-protocol";
import { createEpubSession } from "../epub-session";
import { ReadingFrame } from "../surface/reading-frame";
import type { EpubSurfaceLabels, EpubSurfacePalette } from "../surface/surface-types";
import {
  parseEpubRuntimeCommand,
  type EpubRuntimeCommand,
  type EpubRuntimeEvent,
} from "./messages";

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage?: (data: string) => void };
    __PASEO_EPUB_RUNTIME_RECEIVE__?: (message: unknown) => void;
  }
}

function post(event: EpubRuntimeEvent): void {
  if (window.ReactNativeWebView?.postMessage) {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- the WebView bridge takes only the data
    window.ReactNativeWebView.postMessage(JSON.stringify(event));
  } else if (window.parent !== window) {
    // The browser test mounts this page in an iframe.
    window.parent.postMessage(event, "*");
  }
}

const reader = document.getElementById("reader");
if (!reader) throw new Error("The reader root is missing");
const root = createRoot(reader);

let labels: EpubSurfaceLabels | null = null;
let palette: EpubSurfacePalette | null = null;
let buffer: Uint8Array | null = null;
let size = 0;
let offset = 0;
let book: EpubBook | null = null;
let requested: number | null = null;
let shown: { location: EpubLocation; zoom: number; title?: string } | null = null;
let current: { index: number; page: EpubPage } | null = null;

function render() {
  if (!labels || !palette || !shown || !current || current.index !== shown.location.index) {
    root.render(null);
    return;
  }
  root.render(
    <ReadingFrame
      key={current.index}
      page={current.page}
      name={shown.title ?? ""}
      location={shown.location}
      zoom={shown.zoom}
      navigate={(location) => post({ type: "navigate", location })}
      openExternal={(url) => post({ type: "external", url })}
      labels={labels}
      palette={palette}
    />,
  );
}

const session = createEpubSession((result) => {
  switch (result.type) {
    case "epub": {
      const { type: _type, ...next } = result;
      book = next;
      post({ type: "book", book: next });
      return;
    }
    case "epub-page":
      if ("html" in result.result) {
        current = { index: result.index, page: result.result };
        post({ type: "page", index: result.index, title: result.result.title });
        render();
      } else {
        current = null;
        post({ type: "page", index: result.index, failure: result.result });
        render();
      }
      return;
    case "password":
      post(result);
      return;
    case "error":
      post(result);
  }
});

function decode(data: string, target: Uint8Array, at: number): number {
  const raw = atob(data);
  if (at + raw.length > target.length) return -1;
  for (let i = 0; i < raw.length; i++) target[at + i] = raw.charCodeAt(i);
  return raw.length;
}

function receive(value: unknown): void {
  const command: EpubRuntimeCommand | null = parseEpubRuntimeCommand(value);
  if (!command) return;
  switch (command.type) {
    case "init":
      labels = command.labels;
      palette = command.palette;
      document.documentElement.style.colorScheme = palette.dark ? "dark" : "light";
      document.body.style.background = palette.background;
      render();
      return;
    case "begin":
      size = command.size;
      offset = 0;
      try {
        buffer = new Uint8Array(size);
      } catch {
        // A book past the WebView's memory (Load anyway lifts the read cap) fails now, not by timeout.
        buffer = null;
        post({ type: "error", code: "previewFailed", message: "previewFailed" });
      }
      return;
    case "chunk": {
      const written = buffer ? decode(command.data, buffer, offset) : -1;
      if (written < 0) {
        post({ type: "error", code: "previewFailed", message: "previewFailed" });
        return;
      }
      offset += written;
      post({ type: "chunk-ack", seq: command.seq });
      return;
    }
    case "open": {
      const bytes = buffer;
      if (!bytes || offset !== size) {
        post({ type: "error", code: "previewFailed", message: "previewFailed" });
        return;
      }
      buffer = null;
      void session.receive({ type: "open", bytes: bytes.buffer as ArrayBuffer });
      return;
    }
    case "unlock":
      void session.receive({ type: "unlock", password: command.password });
      return;
    case "show":
      shown = {
        location: command.location,
        zoom: command.zoom,
        ...(command.title === undefined ? {} : { title: command.title }),
      };
      if (book && requested !== command.location.index) {
        requested = command.location.index;
        void session.receive({ type: "epub-page", index: command.location.index });
      }
      render();
  }
}

window.__PASEO_EPUB_RUNTIME_RECEIVE__ = receive;
window.addEventListener("message", (event) => {
  if (window.parent !== window && event.source === window.parent) receive(event.data);
});
post({ type: "ready" });
