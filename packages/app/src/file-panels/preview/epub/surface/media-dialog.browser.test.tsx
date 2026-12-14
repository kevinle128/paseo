import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MediaDialog } from "./media-dialog";
import type { EpubSurfaceLabels, EpubSurfacePalette } from "./surface-types";

const labels: EpubSurfaceLabels = {
  readAloud: "Read aloud",
  pauseNarration: "Pause narration",
  narrationFailed: "Could not play narration.",
  audioPreview: "Audio preview",
  videoPreview: "Video preview",
  closeMedia: "Close media",
};
const palette: EpubSurfacePalette = {
  dark: false,
  foreground: "#111",
  muted: "#666",
  border: "#ccc",
  background: "#fff",
};

let root: Root;
let host: HTMLDivElement;
let opener: HTMLButtonElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  opener = document.createElement("button");
  opener.textContent = "opener";
  document.body.append(opener, host);
  opener.focus();
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  opener.remove();
  vi.unstubAllGlobals();
});

function audio(markup: string) {
  const parsed = new DOMParser().parseFromString(markup, "text/html");
  return parsed.querySelector("audio")!;
}

function open(
  onClose: () => void,
  media = audio('<audio title="Chapter song" src="blob:one"></audio>'),
) {
  act(() =>
    root.render(<MediaDialog media={media} labels={labels} palette={palette} onClose={onClose} />),
  );
}

describe("MediaDialog", () => {
  it("is a role dialog element and uses no dialog element", () => {
    open(() => {});
    expect(host.querySelector("dialog")).toBeNull();
    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    const label = dialog?.getAttribute("aria-labelledby");
    expect(document.getElementById(label ?? "")?.textContent).toBe("Chapter song");
  });

  it("moves focus into the dialog and returns it to the opener on close", () => {
    open(() => {});
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Close media");
    act(() => root.render(null));
    expect(document.activeElement).toBe(opener);
  });

  it("closes on Escape, on the close button and on a backdrop click", async () => {
    const onClose = vi.fn();
    open(onClose);
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    await userEvent.click(host.querySelector<HTMLButtonElement>('[aria-label="Close media"]')!);
    expect(onClose).toHaveBeenCalledTimes(2);
    host.firstElementChild!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onClose).toHaveBeenCalledTimes(3);
    host
      .querySelector('[role="dialog"]')!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it("keeps Tab inside the dialog and reaches the player in both directions", async () => {
    open(() => {});
    const close = host.querySelector<HTMLButtonElement>('[aria-label="Close media"]')!;
    const player = host.querySelector("audio")!;
    const dialog = host.querySelector('[role="dialog"]')!;
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    expect(document.activeElement).toBe(player);
    // Inside the native controls the media element stays the active element, so the dialog must
    // leave Tab to the browser there instead of jumping to Close.
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    player.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(player);
    // Tab walks the player's own controls before it wraps back to Close.
    let wrapped = false;
    for (let step = 0; step < 20 && !wrapped; step += 1) {
      await userEvent.keyboard("{Tab}");
      expect(dialog.contains(document.activeElement)).toBe(true);
      wrapped = document.activeElement === close;
    }
    expect(wrapped).toBe(true);
    await userEvent.keyboard("{Tab}");
    expect(document.activeElement).toBe(player);
  });

  it("plays only blob sources", () => {
    open(
      () => {},
      audio(
        '<audio><source src="blob:a" type="audio/wav"><source src="https://example.com/b.wav"></audio>',
      ),
    );
    const sources = Array.from(host.querySelectorAll("audio source"));
    expect(sources.map((source) => source.getAttribute("src"))).toEqual(["blob:a", null]);
    expect(host.querySelector("h2")?.textContent).toBe("Audio preview");
  });
});
