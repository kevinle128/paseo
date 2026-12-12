import { useFileUrl, type PluginFileUrlState } from "@getpaseo/plugin/client";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FileHandle } from "./handle";
import { InMemoryFileSession } from "./testing";

let root: Root;
let container: HTMLDivElement;
let latest: PluginFileUrlState | null = null;

function UrlProbe({ handle, refreshKey }: { handle: FileHandle; refreshKey: number }) {
  latest = useFileUrl(handle.file, { refreshKey });
  return null;
}

async function render(handle: FileHandle, refreshKey: number) {
  await act(async () => root.render(<UrlProbe handle={handle} refreshKey={refreshKey} />));
}

async function readyUrl(): Promise<string> {
  await vi.waitFor(() => expect(latest?.status).toBe("ready"));
  if (latest?.status !== "ready") throw new Error("the URL never became ready");
  return latest.url;
}

async function openFile() {
  const session = new InMemoryFileSession();
  session.put("tone.wav", "bytes");
  const handle = new FileHandle(session, { cwd: "/repo", path: "tone.wav" }, "/repo/tone.wav");
  handle.setObserving(true);
  await vi.waitFor(() => expect(handle.getSnapshot().status).toBe("ready"));
  return { session, handle };
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  latest = null;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("recovers from a failed read when the refresh key rises", async () => {
  const { session, handle } = await openFile();
  session.failNextRead("disk went away");

  await render(handle, 0);
  await vi.waitFor(() => expect(latest?.status).toBe("error"));
  await render(handle, 1);
  expect(await readyUrl()).toBe(session.createdUrls[0]);
  handle.dispose();
});

it("makes a new URL when the refresh key rises and still follows later disk changes", async () => {
  const { session, handle } = await openFile();

  await render(handle, 0);
  const first = await readyUrl();
  await render(handle, 1);
  await vi.waitFor(() => expect(latest).not.toEqual({ status: "ready", url: first }));
  const second = await readyUrl();

  expect(second).not.toBe(first);
  expect(session.releasedUrls).toEqual([first]);

  session.put("tone.wav", "changed on disk");
  await vi.waitFor(() => expect(latest).not.toEqual({ status: "ready", url: second }));
  const third = await readyUrl();
  expect(third).not.toBe(second);
  expect(session.releasedUrls).toEqual([first, second]);
  handle.dispose();
});

it("shows loading from the refresh key change until the retried read succeeds", async () => {
  const { session, handle } = await openFile();
  session.failNextRead("disk went away");
  await render(handle, 0);
  await vi.waitFor(() => expect(latest?.status).toBe("error"));

  const releaseRead = session.deferNextRead();
  await render(handle, 1);

  expect(latest).toEqual({ status: "loading" });
  releaseRead();
  expect(await readyUrl()).toBe(session.createdUrls[0]);
  handle.dispose();
});

it("shows loading, not the previous URL, while a refresh of a ready file runs", async () => {
  const { session, handle } = await openFile();
  await render(handle, 0);
  const first = await readyUrl();

  const releaseRead = session.deferNextRead();
  await render(handle, 1);

  expect(latest).toEqual({ status: "loading" });
  releaseRead();
  expect(await readyUrl()).not.toBe(first);
  handle.dispose();
});
