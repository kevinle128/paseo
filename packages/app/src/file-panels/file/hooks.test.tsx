// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import {
  PluginFileDeletedError,
  PluginFileTooLargeError,
  useFileBytes,
  useFileText,
  useFileUrl,
} from "@getpaseo/plugin/client";
import { describe, expect, it } from "vitest";
import { FileHandle } from "./handle";
import { InMemoryFileSession } from "./testing";

function openFile(content = "first\n") {
  const session = new InMemoryFileSession();
  session.put("notes.md", content);
  const handle = new FileHandle(session, { cwd: "/repo", path: "notes.md" }, "/repo/notes.md");
  handle.setObserving(true);
  return { session, handle, file: handle.file };
}

describe("file hooks", () => {
  it("reads the text, then follows changes without going back to loading", async () => {
    const { session, file } = openFile();
    const states: string[] = [];
    const { result } = renderHook(() => {
      const text = useFileText(file);
      states.push(text.status);
      return text;
    });

    await waitFor(() => expect(result.current).toEqual({ status: "ready", text: "first\n" }));
    act(() => session.put("notes.md", "second\n"));
    await waitFor(() => expect(result.current).toEqual({ status: "ready", text: "second\n" }));

    expect(states.lastIndexOf("loading")).toBeLessThan(states.indexOf("ready"));
  });

  it("reports a deleted file as a PluginFileDeletedError", async () => {
    const { session, file } = openFile();
    const { result } = renderHook(() => useFileText(file));
    await waitFor(() => expect(result.current.status).toBe("ready"));

    act(() => session.remove("notes.md"));

    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.status === "error" && result.current.error).toBeInstanceOf(
      PluginFileDeletedError,
    );
  });

  it("resolves a URL per version and releases the old one", async () => {
    const { session, file } = openFile();
    const { result } = renderHook(() => useFileUrl(file));
    await waitFor(() => expect(result.current).toEqual({ status: "ready", url: "blob:test/1" }));

    act(() => session.put("notes.md", "second\n"));

    await waitFor(() => expect(result.current).toEqual({ status: "ready", url: "blob:test/2" }));
    expect(session.releasedUrls).toEqual(["blob:test/1"]);
  });

  it("keeps the cap on a reload after a change, and shows loading when the cap is lifted", async () => {
    const { session, file } = openFile("small");
    const { result, rerender } = renderHook(({ maxBytes }) => useFileBytes(file, { maxBytes }), {
      initialProps: { maxBytes: 10 },
    });
    await waitFor(() => expect(result.current.status).toBe("ready"));

    act(() => session.put("notes.md", "x".repeat(20)));
    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.status === "error" && result.current.error).toBeInstanceOf(
      PluginFileTooLargeError,
    );

    rerender({ maxBytes: Infinity });
    expect(result.current).toEqual({ status: "loading" });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.status === "ready" && result.current.bytes.byteLength).toBe(20);
  });

  it("reports an invalid cap as a RangeError instead of staying on loading", async () => {
    const { file } = openFile("small");
    const { result } = renderHook(() => useFileText(file, { maxBytes: Number.NaN }));

    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.status === "error" && result.current.error).toBeInstanceOf(RangeError);
  });

  it("aborts the read a new load replaces", async () => {
    const { session, file } = openFile("first\n");
    const release = session.deferNextRead();
    const { result } = renderHook(() => useFileText(file, { maxBytes: 100 }));
    await waitFor(() => expect(session.reads).toHaveLength(1));

    act(() => session.put("notes.md", "second\n"));
    await waitFor(() => expect(session.reads).toHaveLength(2));

    expect(session.reads[0]?.signal?.aborted).toBe(true);
    expect(session.reads[1]?.signal?.aborted).toBe(false);
    await waitFor(() => expect(result.current).toEqual({ status: "ready", text: "second\n" }));
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(result.current).toEqual({ status: "ready", text: "second\n" });
  });
});
