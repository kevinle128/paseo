/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- each case renders the frame with its own handlers and page */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EpubPage } from "../epub-protocol";
import { elementById, queryAll } from "./document-access";
import { epubSource, releaseLinks } from "./epub-source";
import { ReadingFrame } from "./reading-frame";
import type { EpubSurfaceLabels, EpubSurfacePalette } from "./surface-types";

const labels: EpubSurfaceLabels = {
  readAloud: "Read aloud",
  pauseNarration: "Pause narration",
  narrationFailed: "Could not play narration.",
  audioPreview: "Audio preview",
  videoPreview: "Video preview",
  closeMedia: "Close",
};
const palette = (dark: boolean): EpubSurfacePalette => ({
  dark,
  foreground: "#111",
  muted: "#666",
  border: "#ccc",
  background: "#fff",
});
const page: EpubPage = {
  html: '<p id="top">Opening text</p><a id="jump" href="#" data-epub-index="1" data-epub-anchor="tail">Jump</a><a id="site" href="#" data-epub-external="https://example.com/x">Site</a>',
};

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  host.style.height = "400px";
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function render(dark = false, navigate: (location: { index: number }) => void = () => {}) {
  act(() =>
    root.render(
      <ReadingFrame
        page={page}
        name="Book"
        location={{ index: 0 }}
        zoom={1}
        navigate={navigate}
        openExternal={() => {}}
        labels={labels}
        palette={palette(dark)}
      />,
    ),
  );
}

const frame = () => {
  const found = host.querySelector("iframe");
  if (!found) throw new Error("no frame");
  return found;
};
const loaded = (target: HTMLIFrameElement) =>
  vi.waitFor(() => {
    const doc = target.contentDocument;
    if (!doc || doc.readyState !== "complete" || !doc.body?.textContent) throw new Error("loading");
  });

describe("ReadingFrame link gate", () => {
  it("is closed to input in its first render and opens after the handler is registered", async () => {
    render();
    const target = frame();
    expect(target.style.pointerEvents).toBe("none");
    expect(target.hasAttribute("inert")).toBe(true);
    expect(target.tabIndex).toBe(-1);
    await vi.waitFor(() => expect(target.hasAttribute("inert")).toBe(false));
    expect(target.style.pointerEvents).toBe("");
    expect(target.contentWindow?.location.href).toBe("about:srcdoc");
  });

  it("closes the frame again when the theme rewrites the page", async () => {
    render();
    await vi.waitFor(() => expect(frame().hasAttribute("inert")).toBe(false));
    render(true);
    expect(frame().hasAttribute("inert")).toBe(true);
    await vi.waitFor(() => expect(frame().hasAttribute("inert")).toBe(false));
  });

  it("gives a chapter link its href only after load and reports a link press", async () => {
    const navigate = vi.fn();
    render(false, navigate);
    const target = frame();
    await vi.waitFor(() => expect(target.hasAttribute("inert")).toBe(false));
    const doc = target.contentDocument!;
    const link = elementById(doc, "jump")!;
    expect(link.getAttribute("href")).toBe("#");
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(navigate).toHaveBeenCalledWith({ index: 1, anchor: "tail" });
    expect(target.contentWindow?.location.href).toBe("about:srcdoc");
    expect(queryAll(doc, "a[data-epub-held-link]")).toHaveLength(0);
  });
});

describe("chapter links before the handler exists", () => {
  it("cannot navigate the frame when a click is dispatched on them", async () => {
    const bare = document.createElement("iframe");
    bare.setAttribute("sandbox", "allow-same-origin");
    bare.srcdoc = epubSource(page, false);
    document.body.append(bare);
    try {
      await loaded(bare);
      const doc = bare.contentDocument!;
      const link = elementById(doc, "jump")!;
      expect(link.hasAttribute("href")).toBe(false);
      link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(bare.contentWindow?.location.href).toBe("about:srcdoc");
      expect(bare.contentDocument?.body.textContent).toContain("Opening text");
      releaseLinks(doc);
      expect(link.getAttribute("href")).toBe("#");
    } finally {
      bare.remove();
    }
  });

  it("would navigate the frame if the link kept its href", async () => {
    const bare = document.createElement("iframe");
    bare.setAttribute("sandbox", "allow-same-origin");
    bare.srcdoc = `<!doctype html><body>${page.html}</body>`;
    document.body.append(bare);
    try {
      await loaded(bare);
      const link = elementById(bare.contentDocument!, "jump")!;
      link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      await vi.waitFor(() => expect(bare.contentWindow?.location.href).not.toBe("about:srcdoc"));
    } finally {
      bare.remove();
    }
  });
});
