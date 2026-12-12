import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { server, userEvent } from "vitest/browser";
import { VideoPlayer } from "./video-player";

const WEBM_SIZE = 4218;
const AVI_SIZE = 9816;

let webm: Uint8Array;
let avi: Uint8Array;
let root: Root;
let container: HTMLDivElement;
let urls: string[] = [];
let errors: string[] = [];

async function fixture(name: string, size: number): Promise<Uint8Array> {
  const text = await server.commands.readFile(`e2e/fixtures/video/${name}`, "base64");
  const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  expect(bytes.length).toBe(size);
  return bytes;
}

beforeAll(async () => {
  webm = await fixture("clip.webm", WEBM_SIZE);
  avi = await fixture("clip.avi", AVI_SIZE);
});

function blobUrl(bytes: Uint8Array, type: string): string {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  urls.push(url);
  return url;
}

function recordError(uri: string) {
  errors.push(uri);
}

async function render(uri: string, panelActive = true) {
  await act(async () =>
    root.render(
      <VideoPlayer
        uri={uri}
        label="clip.webm"
        panelActive={panelActive}
        onError={recordError}
        testID="video"
      />,
    ),
  );
}

function videoElement(): HTMLVideoElement {
  const element = container.querySelector("video");
  if (!element) throw new Error("the video element is not rendered");
  return element;
}

function nextEvent(target: EventTarget, name: string): Promise<void> {
  return new Promise((resolve) => target.addEventListener(name, () => resolve(), { once: true }));
}

function countEvents(target: EventTarget, name: string): () => number {
  let count = 0;
  target.addEventListener(name, () => {
    count += 1;
  });
  return () => count;
}

async function loaded(video: HTMLVideoElement): Promise<void> {
  await vi.waitFor(() => expect(video.readyState).toBeGreaterThanOrEqual(1));
}

/** A real click gives the page the user activation Chromium needs before it lets media play. */
async function activate(video: HTMLVideoElement): Promise<void> {
  await userEvent.click(container);
  video.muted = true;
  // A 1 s clip can end and pause by itself.
  video.loop = true;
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

describe("VideoPlayer", () => {
  it("loads metadata of a WebM clip", async () => {
    await render(blobUrl(webm, "video/webm"));
    const video = videoElement();

    expect(video.controls).toBe(true);
    expect(video.getAttribute("preload")).toBe("metadata");
    expect(video.getAttribute("aria-label")).toBe("clip.webm");
    await loaded(video);
    expect(video.duration).toBeGreaterThan(0);
  });

  it("seeks inside a local blob URL", async () => {
    await render(blobUrl(webm, "video/webm"));
    const video = videoElement();
    await loaded(video);
    const seeked = nextEvent(video, "seeked");
    video.currentTime = 0.5;
    await seeked;
    expect(Math.abs(video.currentTime - 0.5)).toBeLessThan(0.1);
  });

  it("plays a WebM blob typed application/octet-stream", async () => {
    await render(blobUrl(webm, "application/octet-stream"));
    await loaded(videoElement());
    expect(errors).toEqual([]);
  });

  it("reports an AVI clip as an error with its uri", async () => {
    const aviUrl = blobUrl(avi, "video/x-msvideo");
    await render(aviUrl);
    await vi.waitFor(() => expect(errors).toEqual([aviUrl]));
  });

  it("keeps the loaded element when it renders again with the same URL", async () => {
    const url = blobUrl(webm, "video/webm");
    await render(url);
    const video = videoElement();
    await loaded(video);
    const loadstarts = countEvents(video, "loadstart");

    await render(url);
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(videoElement()).toBe(video);
    expect(loadstarts()).toBe(0);
  });

  it("an error of the old version does not fail the new version", async () => {
    const aviUrl = blobUrl(avi, "video/x-msvideo");
    await render(aviUrl);
    await vi.waitFor(() => expect(errors).toEqual([aviUrl]));

    await render(blobUrl(webm, "video/webm"));
    await loaded(videoElement());

    expect(errors).toEqual([aviUrl]);
  });

  it("swaps to a changed file only while paused", async () => {
    const first = blobUrl(webm, "video/webm");
    await render(first);
    const video = videoElement();
    await loaded(video);
    await activate(video);
    await video.play();
    await vi.waitFor(() => expect(video.currentTime).toBeGreaterThan(0));

    const loadstarts = countEvents(video, "loadstart");
    await render(blobUrl(webm, "video/webm"));
    // The file handle releases the URL it gave as soon as a newer version resolves.
    URL.revokeObjectURL(first);
    await vi.waitFor(() => expect(video.dataset.pendingVersion).toBe("true"));
    expect(loadstarts()).toBe(0);
    expect(video.paused).toBe(false);

    const reloaded = nextEvent(video, "loadedmetadata");
    await act(async () => video.pause());
    await vi.waitFor(() => expect(video.dataset.pendingVersion).toBe("false"));
    await reloaded;
    expect(loadstarts()).toBe(1);
  });

  it("loads a changed file at once when paused", async () => {
    await render(blobUrl(webm, "video/webm"));
    const video = videoElement();
    await loaded(video);
    const loadstarts = countEvents(video, "loadstart");
    const reloaded = nextEvent(video, "loadedmetadata");

    await render(blobUrl(webm, "video/webm"));

    await reloaded;
    expect(loadstarts()).toBe(1);
  });

  it("pauses when the tab is hidden and does not resume", async () => {
    const url = blobUrl(webm, "video/webm");
    await render(url);
    const video = videoElement();
    await loaded(video);
    await activate(video);
    await video.play();
    expect(video.paused).toBe(false);

    await render(url, false);
    expect(video.paused).toBe(true);

    await render(url, true);
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    expect(video.paused).toBe(true);
  });

  it("a Play started while the tab is hidden is stopped (late-play guard)", async () => {
    await render(blobUrl(webm, "video/webm"), false);
    const video = videoElement();
    await activate(video);
    await vi.waitFor(() => expect(video.currentSrc).toMatch(/^blob:/));

    const played = nextEvent(video, "play");
    const paused = nextEvent(video, "pause");
    const request = video.play().catch(() => undefined);
    await played;
    await paused;
    await request;
    await loaded(video);

    expect(video.paused).toBe(true);
  });

  it("a Play pressed during load stays paused when the tab is then hidden", async () => {
    const url = blobUrl(webm, "video/webm");
    await render(url, true);
    const video = videoElement();
    await activate(video);
    await vi.waitFor(() => expect(video.currentSrc).toMatch(/^blob:/));

    const request = video.play().catch(() => undefined);
    await render(url, false);
    await request;
    await loaded(video);

    expect(video.paused).toBe(true);
  });
});
