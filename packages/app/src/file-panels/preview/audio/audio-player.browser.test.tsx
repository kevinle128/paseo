import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { AudioPlayer, canPlayAudio } from "./audio-player";
import { pcmWavBytes } from "./testing";

let root: Root;
let container: HTMLDivElement;
let urls: string[] = [];
let errors: string[] = [];

function wavUrl(seconds: number): string {
  const url = URL.createObjectURL(new Blob([pcmWavBytes({ seconds })], { type: "audio/wav" }));
  urls.push(url);
  return url;
}

function recordError() {
  errors.push("error");
}

async function render(src: string, active = true) {
  await act(async () =>
    root.render(<AudioPlayer src={src} name="tone.wav" onError={recordError} active={active} />),
  );
}

function audioElement(): HTMLAudioElement {
  const element = container.querySelector("audio");
  if (!element) throw new Error("the audio element is not rendered");
  return element;
}

/** A real click gives the page the user activation Chromium needs before it lets media play. */
async function playMuted(audio: HTMLAudioElement): Promise<void> {
  await userEvent.click(container);
  audio.muted = true;
  await audio.play();
}

async function loaded(element: HTMLAudioElement): Promise<void> {
  await vi.waitFor(() => expect(element.readyState).toBeGreaterThanOrEqual(1));
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  urls = [];
  errors = [];
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  for (const url of urls) URL.revokeObjectURL(url);
  vi.unstubAllGlobals();
});

describe("canPlayAudio", () => {
  it("trusts the browser for a declared type and falls back to the extension", () => {
    expect(canPlayAudio({ name: "tone.wav" })).toBe(true);
    expect(canPlayAudio({ name: "tone.aiff" })).toBe(false);
    expect(canPlayAudio({ name: "tone.wav", mimeType: "audio/wave" })).toBe(true);
    expect(canPlayAudio({ name: "tone.WAV", mimeType: "application/octet-stream" })).toBe(true);
  });
});

/** The object URL the element plays, once the player has made its own copy of the bytes. */
async function playedUrl(audio: HTMLAudioElement): Promise<string> {
  await vi.waitFor(() => expect(audio.getAttribute("src")).toMatch(/^blob:/));
  return audio.getAttribute("src") ?? "";
}

async function isReadable(url: string): Promise<boolean> {
  try {
    await (await fetch(url)).blob();
    return true;
  } catch {
    return false;
  }
}

describe("AudioPlayer", () => {
  it("loads the file and plays it", async () => {
    await render(wavUrl(2));
    const audio = audioElement();

    expect(audio.controls).toBe(true);
    expect(audio.getAttribute("preload")).toBe("metadata");
    expect(audio.getAttribute("aria-label")).toBe("tone.wav");
    await vi.waitFor(() => expect(audio.duration).toBe(2));
    await playMuted(audio);
    await vi.waitFor(() => expect(audio.currentTime).toBeGreaterThan(0.2));
    audio.pause();
  });

  it("swaps to a new file only while paused", async () => {
    await render(wavUrl(2));
    const audio = audioElement();
    await vi.waitFor(() => expect(audio.duration).toBe(2));
    const playing = await playedUrl(audio);
    await playMuted(audio);

    await render(wavUrl(3));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(audio.getAttribute("src")).toBe(playing);
    await act(async () => audio.pause());

    await vi.waitFor(() => expect(audio.getAttribute("src")).not.toBe(playing));
    await vi.waitFor(() => expect(audio.duration).toBe(3));
  });

  it("keeps the old bytes readable until the element swaps to the new file", async () => {
    const original = wavUrl(2);
    await render(original);
    const audio = audioElement();
    await vi.waitFor(() => expect(audio.duration).toBe(2));
    const playing = await playedUrl(audio);
    await playMuted(audio);
    // The file handle releases the URL it gave as soon as a newer version resolves.
    URL.revokeObjectURL(original);

    await render(wavUrl(3));
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(audio.getAttribute("src")).toBe(playing);
    expect(await isReadable(playing)).toBe(true);
    await act(async () => audio.pause());
    await vi.waitFor(() => expect(audio.getAttribute("src")).not.toBe(playing));
    await vi.waitFor(async () => expect(await isReadable(playing)).toBe(false));
  });

  it("reports a file that cannot be decoded once", async () => {
    const broken = URL.createObjectURL(new Blob([new Uint8Array(16)], { type: "audio/wav" }));
    urls.push(broken);

    await render(broken);

    await vi.waitFor(() => expect(errors).toHaveLength(1));
  });

  it("reports a URL that cannot be read once", async () => {
    const released = wavUrl(2);
    URL.revokeObjectURL(released);

    await render(released);

    await vi.waitFor(() => expect(errors).toHaveLength(1));
  });

  it("keeps playing after the panel's URL is released", async () => {
    const url = wavUrl(2);
    await render(url);
    const audio = audioElement();
    await loaded(audio);
    const ended = new Promise<void>((resolve) => {
      audio.addEventListener("ended", () => resolve(), { once: true });
    });
    await playMuted(audio);
    URL.revokeObjectURL(url);
    audio.currentTime = 1.9;

    await ended;
    expect(errors).toEqual([]);
  });
});

describe("AudioPlayer in a hidden tab", () => {
  it("pauses when its file tab becomes inactive and stays paused", async () => {
    await render(wavUrl(5));
    const audio = audioElement();
    await vi.waitFor(() => expect(audio.getAttribute("src")).toBeTruthy());
    await loaded(audio);
    await playMuted(audio);
    expect(audio.paused).toBe(false);

    await render(urls[0], false);
    expect(audio.paused).toBe(true);

    await render(urls[0], true);
    expect(audio.paused).toBe(true);
  });

  it("pauses a play that starts while its file tab is inactive", async () => {
    await render(wavUrl(5), false);
    const audio = audioElement();
    await vi.waitFor(() => expect(audio.getAttribute("src")).toBeTruthy());
    await loaded(audio);

    // A play from outside the panel, such as the browser's media controls. The panel's pause can
    // reject the pending play with an AbortError, so wait for both events, not the play promise.
    const played = new Promise((resolve) =>
      audio.addEventListener("play", resolve, { once: true }),
    );
    const paused = new Promise((resolve) =>
      audio.addEventListener("pause", resolve, { once: true }),
    );
    await userEvent.click(container);
    audio.muted = true;
    const request = audio.play().catch((error: unknown) => {
      if (!(error instanceof DOMException && error.name === "AbortError")) throw error;
    });
    await played;
    await paused;
    await request;
    expect(audio.paused).toBe(true);
  });
});
