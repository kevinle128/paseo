import React, { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attributeOf, elementById } from "./document-access";
import { Narration } from "./narration";
import type { EpubSurfaceLabels, EpubSurfacePalette } from "./surface-types";

const labels: EpubSurfaceLabels = {
  readAloud: "Read aloud",
  pauseNarration: "Pause narration",
  narrationFailed: "Could not play narration.",
  audioPreview: "Audio preview",
  videoPreview: "Video preview",
  closeMedia: "Close",
};
const palette: EpubSurfacePalette = {
  dark: false,
  foreground: "#111",
  muted: "#666",
  border: "#ccc",
  background: "#fff",
};

// A silent 8 kHz mono 8-bit WAV of the given length in seconds.
function silentWav(seconds: number) {
  const samples = 8000 * seconds;
  const bytes = new Uint8Array(44 + samples).fill(128);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string) =>
    [...value].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 8000, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  text(36, "data");
  view.setUint32(40, samples, true);
  return new Blob([bytes], { type: "audio/wav" });
}

let root: Root;
let host: HTMLDivElement;
let frame: HTMLIFrameElement;
let source: string;

beforeEach(async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin");
  // Both anchors are forms whose controls replace `classList`.
  frame.srcdoc =
    '<!doctype html><body><form id="first"><input name="classList"></form><form id="second"><input name="classList"></form></body>';
  document.body.append(host, frame);
  await new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
  source = URL.createObjectURL(silentWav(2));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  frame.remove();
  URL.revokeObjectURL(source);
  vi.unstubAllGlobals();
});

const activeIn = (id: string) =>
  attributeOf(elementById(frame.contentDocument!, id)!, "class")?.includes(
    "t3-epub-narration-active",
  );

function mount() {
  const ref = createRef<HTMLIFrameElement>();
  (ref as { current: HTMLIFrameElement | null }).current = frame;
  act(() =>
    root.render(
      <Narration
        cues={[
          { src: source, begin: 0, end: 0.3, anchor: "first" },
          { src: source, begin: 0.3, end: 1.5, anchor: "second" },
        ]}
        frame={ref}
        labels={labels}
        palette={palette}
      />,
    ),
  );
}

describe("Narration highlight", () => {
  it("moves and clears the highlight when the anchors clobber classList", async () => {
    mount();
    await userEvent.click(host.querySelector("button")!);
    await vi.waitFor(() => expect(activeIn("first")).toBe(true), { timeout: 5000 });
    // The cue advances: the first anchor loses the class and the second gains it.
    await vi.waitFor(() => expect(activeIn("second")).toBe(true), { timeout: 5000 });
    expect(activeIn("first")).toBe(false);
    // Unmounting clears the class of the last highlighted anchor.
    act(() => root.render(null));
    expect(activeIn("second")).toBe(false);
  });
});
