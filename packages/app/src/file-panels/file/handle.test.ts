import {
  PluginFileConflictError,
  PluginFileDeletedError,
  PluginFileTooLargeError,
  type PluginFileEvent,
} from "@getpaseo/plugin/client";
import { describe, expect, it } from "vitest";
import { FileHandle } from "./handle";
import { InMemoryFileSession } from "./testing";

async function openFile(content: string | Uint8Array = "first\n") {
  const session = new InMemoryFileSession();
  session.put("notes.md", content);
  const handle = new FileHandle(session, { cwd: "/repo", path: "notes.md" }, "/repo/notes.md");
  handle.setObserving(true);
  await settle();
  const events: PluginFileEvent["type"][] = [];
  handle.file.watch((event) => events.push(event.type));
  return { session, handle, file: handle.file, events };
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("FileHandle", () => {
  it("describes the file from its stat before anything reads it", async () => {
    const { handle, file } = await openFile("# Notes\n");

    expect(handle.getSnapshot()).toMatchObject({ status: "ready", kind: "text", size: 8 });
    expect([file.path, file.name, file.extension, file.mimeType, file.size]).toEqual([
      "/repo/notes.md",
      "notes.md",
      "md",
      "text/plain",
      8,
    ]);
  });

  it("writes over the version it read and refreshes the stat", async () => {
    const { session, file, events } = await openFile();

    expect(await file.readText()).toBe("first\n");
    await file.writeText("second, longer\n");

    expect(session.text("notes.md")).toBe("second, longer\n");
    expect(file.size).toBe(15);
    expect(events).toEqual([]);
  });

  it("rejects a write after an external change unless forced", async () => {
    const { session, file, events } = await openFile();
    await file.readText();

    session.put("notes.md", "external\n");
    await expect(file.writeText("mine\n")).rejects.toBeInstanceOf(PluginFileConflictError);
    expect(session.text("notes.md")).toBe("external\n");

    await file.writeText("mine\n", { force: true });
    expect(session.text("notes.md")).toBe("mine\n");
    expect(events).toEqual(["changed"]);
  });

  it("rejects a write over a deleted file it has not observed yet", async () => {
    const { session, handle, file } = await openFile();
    await file.readText();
    handle.setObserving(false);
    session.remove("notes.md");

    await expect(file.writeText("mine\n")).rejects.toBeInstanceOf(PluginFileDeletedError);
    await expect(file.writeText("mine\n", { force: true })).rejects.toBeInstanceOf(
      PluginFileDeletedError,
    );
  });

  it("forces over a change it has not observed yet", async () => {
    const { session, handle, file } = await openFile();
    await file.readText();
    handle.setObserving(false);
    session.put("notes.md", "unobserved\n");

    await file.writeText("mine\n", { force: true });

    expect(session.text("notes.md")).toBe("mine\n");
  });

  it("keeps a byte order mark it read", async () => {
    const { session, file } = await openFile(
      new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("bom\r\n")]),
    );

    expect(await file.readText()).toBe("bom\r\n");
    await file.writeText("saved\r\n");

    expect(session.text("notes.md")).toBe("﻿saved\r\n");
  });

  it("tells watchers about each external version once, and about deletion", async () => {
    const { session, file, events } = await openFile();

    session.put("notes.md", "external\n");
    await file.readText();
    session.remove("notes.md");
    session.remove("notes.md");
    await settle();
    session.put("notes.md", "restored\n");

    expect(events).toEqual(["changed", "deleted", "changed"]);
  });

  it("keeps the stat of a deleted file, so its panel stays mounted", async () => {
    const { session, handle } = await openFile();

    session.remove("notes.md");
    await settle();

    expect(handle.getSnapshot()).toMatchObject({ status: "ready", kind: "text" });
  });

  it("does not report a deletion when the file is back before a read confirms it", async () => {
    const { session, events } = await openFile();

    session.remove("notes.md");
    session.put("notes.md", "first\n");
    await settle();

    expect(events).toEqual(["changed"]);
  });

  it("reports what changed while the tab was off screen", async () => {
    const { session, handle, events } = await openFile();

    handle.setObserving(false);
    session.put("notes.md", "while hidden\n");
    expect(events).toEqual([]);
    handle.setObserving(true);
    await settle();

    expect(events).toEqual(["changed"]);
    expect(session.observerCount()).toBe(1);
  });

  it("reads after its own pending writes", async () => {
    const { file } = await openFile();
    await file.readText();

    const write = file.writeText("flushed\n");
    const read = file.readText();

    await write;
    expect(await read).toBe("flushed\n");
  });

  it("holds writes while the tab asks to discard them, and drops them when it closes", async () => {
    const { session, handle, file } = await openFile();
    await file.readText();

    const resume = handle.holdWrites();
    const kept = file.writeText("kept\n");
    await settle();
    expect(session.text("notes.md")).toBe("first\n");
    resume();
    await kept;
    expect(session.text("notes.md")).toBe("kept\n");

    handle.holdWrites();
    const dropped = file.writeText("dropped\n");
    handle.dispose();
    await expect(dropped).rejects.toThrow("The file tab was closed.");
    expect(session.text("notes.md")).toBe("kept\n");
  });

  it("owns one URL per version and releases it when replaced or closed", async () => {
    const { session, handle, file } = await openFile();

    const first = await file.url();
    expect(await file.url()).toBe(first);
    session.put("notes.md", "changed\n");
    const second = await file.url();

    expect(second).not.toBe(first);
    expect(session.createdUrls).toEqual([first, second]);
    expect(session.releasedUrls).toEqual([first]);
    handle.dispose();
    expect(session.releasedUrls).toEqual([first, second]);
  });

  it("makes a new URL on refresh when the version is unchanged and releases the old one", async () => {
    const { session, file } = await openFile();

    const first = await file.url();
    const refreshed = await file.url({ refresh: true });

    expect(refreshed).not.toBe(first);
    expect(session.createdUrls).toEqual([first, refreshed]);
    expect(session.releasedUrls).toEqual([first]);
  });

  it("keeps the newest URL when an older refresh finishes last", async () => {
    const { session, file } = await openFile();
    const first = await file.url();

    const releaseRead = session.deferNextRead();
    const refresh = file.url({ refresh: true });
    session.put("notes.md", "changed\n");
    const newest = await file.url();
    releaseRead();
    const refreshed = await refresh;

    expect(refreshed).toBe(newest);
    expect(session.createdUrls).toHaveLength(3);
    const [, , staleOwn] = session.createdUrls;
    expect(session.releasedUrls).toEqual([first, staleOwn]);
    expect(session.releasedUrls).not.toContain(newest);
  });

  it("answers a plain URL request with the running refresh instead of a URL it will release", async () => {
    const { session, file } = await openFile();
    const first = await file.url();

    const releaseRead = session.deferNextRead();
    const refresh = file.url({ refresh: true });
    const plain = file.url();
    releaseRead();
    const [refreshed, answered] = await Promise.all([refresh, plain]);

    expect(answered).toBe(refreshed);
    expect(session.releasedUrls).toEqual([first]);
    expect(session.releasedUrls).not.toContain(answered);
  });

  it("writes bytes", async () => {
    const { session, file } = await openFile();
    await file.readBytes();

    await file.writeBytes(new Uint8Array([1, 2, 3]));

    expect(session.writes).toEqual(["bytes:3"]);
  });

  it("reads a byte range with the version it came from", async () => {
    const { file } = await openFile("0123456789");

    const first = await file.readRange(2, 4);
    expect(new TextDecoder().decode(first.bytes)).toBe("2345");
    expect(first.size).toBe(10);

    const past = await file.readRange(10, 4, { expectedRevision: first.revision });
    expect(past.bytes.byteLength).toBe(0);
  });

  it("rejects a range of a file that changed since the expected revision", async () => {
    const { session, file } = await openFile("0123456789");
    const first = await file.readRange(0, 4);

    session.put("notes.md", "0123456789abcdef");

    await expect(file.readRange(4, 4, { expectedRevision: first.revision })).rejects.toBeInstanceOf(
      PluginFileConflictError,
    );
  });

  it("rejects a range of a deleted file", async () => {
    const { session, file } = await openFile("0123456789");
    session.remove("notes.md");

    await expect(file.readRange(0, 4)).rejects.toBeInstanceOf(PluginFileDeletedError);
  });

  it("rejects a range once the tab is closed", async () => {
    const { handle, file } = await openFile("0123456789");
    handle.dispose();

    await expect(file.readRange(0, 4)).rejects.toThrow("The file tab was closed.");
  });
});

async function until(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100 && !condition(); attempt += 1) await settle();
  expect(condition()).toBe(true);
}

describe("FileHandle bounded reads", () => {
  it("refuses a file whose stat passes the cap, with its size, without a read", async () => {
    const { session, file } = await openFile("x".repeat(20));

    const refused = await file.readBytes({ maxBytes: 10 }).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(PluginFileTooLargeError);
    expect(refused).toMatchObject({ sizeBytes: 20, maxBytes: 10 });
    expect(session.reads).toHaveLength(0);
  });

  it("refuses a file that grew after its stat and leaves its version unseen", async () => {
    const { session, file, events } = await openFile("12345");

    session.put("notes.md", "x".repeat(20), { silent: true });
    await expect(file.readBytes({ maxBytes: 10 })).rejects.toBeInstanceOf(PluginFileTooLargeError);
    session.announce("notes.md");

    expect(events).toEqual(["changed"]);
  });

  it("reads a file past any cap when the cap is Infinity", async () => {
    const { file } = await openFile("x".repeat(20));

    expect((await file.readBytes({ maxBytes: Infinity })).byteLength).toBe(20);
  });

  it("rejects an aborted read with its reason and does not adopt the version it read", async () => {
    const { session, file } = await openFile("v1");
    await file.readText();
    session.put("notes.md", "v2", { silent: true });
    const release = session.deferNextRead();
    const controller = new AbortController();
    const reason = new Error("cancelled by the viewer");

    const read = file.readBytes({ signal: controller.signal }).catch((error: unknown) => error);
    await until(() => session.reads.length === 1);
    controller.abort(reason);
    release();

    expect(await read).toBe(reason);
    // The base is still v1, so a write over the unseen v2 conflicts.
    await expect(file.writeText("x")).rejects.toBeInstanceOf(PluginFileConflictError);
  });

  it("does not read a removed and rewritten large file whole, and does not report it deleted", async () => {
    const { session, events } = await openFile("small");
    const release = session.deferNextRead();

    session.remove("notes.md");
    session.put("notes.md", "x".repeat(20), { silent: true });
    release();
    await settle();

    expect(session.reads.at(-1)).toMatchObject({ maxBytes: 1, defaultTimeout: true });
    expect(events).toEqual([]);
    session.announce("notes.md");
    expect(events).toEqual(["changed"]);
  });

  it("passes the cap of a URL to its read and creates no URL for a file past it", async () => {
    const { session, file } = await openFile("ab");
    session.put("notes.md", "abcde", { silent: true });

    await expect(file.url({ maxBytes: 3 })).rejects.toBeInstanceOf(PluginFileTooLargeError);

    expect(session.reads.at(-1)?.maxBytes).toBe(3);
    expect(session.createdUrls).toEqual([]);
  });

  it("rejects a cap that is not a positive integer without a read", async () => {
    const { session, file } = await openFile("12345");
    await file.url();
    const readsBefore = session.reads.length;

    for (const maxBytes of [1.5, 0, -1, Number.NaN]) {
      await expect(file.readBytes({ maxBytes })).rejects.toBeInstanceOf(RangeError);
      await expect(file.url({ maxBytes })).rejects.toBeInstanceOf(RangeError);
    }

    expect(session.reads).toHaveLength(readsBefore);
  });

  it("makes a cached URL obey the cap and the signal", async () => {
    const { file } = await openFile("12345");
    await file.url();
    const reason = new Error("already cancelled");

    await expect(file.url({ maxBytes: 3 })).rejects.toBeInstanceOf(PluginFileTooLargeError);
    await expect(file.url({ signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  });

  it("does not reject a caller with no signal when a newer request is aborted", async () => {
    const { session, file } = await openFile("12345");
    const releaseCreate = session.holdCreateUrl();
    const releaseRead = session.deferNextRead();
    const controller = new AbortController();

    const plain = file.url().catch((error: unknown) => error);
    const signalled = file.url({ signal: controller.signal }).catch((error: unknown) => error);
    await until(() => session.reads.length === 2 && session.createUrlWaiting === 1);
    controller.abort(new Error("cancelled by the viewer"));
    releaseRead();
    await until(() => session.createUrlWaiting === 2);
    releaseCreate();

    // The plain caller gets a valid URL of its own, kept as the current one.
    const url = await plain;
    expect(typeof url).toBe("string");
    expect(await signalled).toBeInstanceOf(Error);
    expect(session.createdUrls).toHaveLength(2);
    expect(session.releasedUrls).not.toContain(url);
    expect(await file.url()).toBe(url);
    expect(session.createdUrls).toHaveLength(2);
  });

  it("does not answer a capped caller with a newer URL past its cap", async () => {
    const { session, file } = await openFile("12345");
    const releaseCreate = session.holdCreateUrl();

    const capped = file.url({ maxBytes: 10 }).catch((error: unknown) => error);
    await until(() => session.createUrlWaiting === 1);
    session.put("notes.md", "x".repeat(20), { silent: true });
    const uncapped = file.url({ refresh: true });
    await until(() => session.createUrlWaiting === 2);
    releaseCreate();

    const newest = await uncapped;
    const refused = await capped;
    expect(refused).toBeInstanceOf(PluginFileTooLargeError);
    expect(refused).toMatchObject({ sizeBytes: 20, maxBytes: 10 });
    expect(session.releasedUrls).toEqual([session.createdUrls[0]]);
    expect(session.releasedUrls).not.toContain(newest);
  });

  it("rejects and releases its own URL when aborted while waiting for a newer request", async () => {
    const { session, file } = await openFile("12345");
    const releaseCreate = session.holdCreateUrl();
    const controller = new AbortController();
    const reason = new Error("cancelled by the viewer");

    const older = file.url({ signal: controller.signal }).catch((error: unknown) => error);
    await until(() => session.createUrlWaiting === 1);
    const releaseRead = session.deferNextRead();
    const newer = file.url({ refresh: true });
    await until(() => session.reads.length === 2);
    releaseCreate();
    await until(() => session.createdUrls.length === 1);
    await settle();
    controller.abort(reason);

    expect(await older).toBe(reason);
    expect(session.releasedUrls).toEqual([session.createdUrls[0]]);
    releaseRead();
    const newest = await newer;
    expect(session.releasedUrls).not.toContain(newest);
    expect(await file.url()).toBe(newest);
  });

  it("rejects a waiting older caller when the newer caller closes the tab", async () => {
    const { session, handle, file } = await openFile("12345");
    const releaseCreate = session.holdCreateUrl();
    const controller = new AbortController();

    const older = file.url({ signal: controller.signal }).catch((error: unknown) => error);
    await until(() => session.createUrlWaiting === 1);
    const newer = file.url({ refresh: true }).then((url) => {
      handle.dispose();
      return url;
    });
    await until(() => session.createUrlWaiting === 2);
    releaseCreate();

    const newest = await newer;
    expect(session.releasedUrls).toContain(newest);
    const answer = await older;
    expect(answer).toBeInstanceOf(Error);
    expect(answer).toMatchObject({ message: "The file tab was closed." });
  });

  it("never hands a waiting older caller a URL the tab released after its checks", async () => {
    // Each count closes the tab in a later microtask turn, up to the one in which the older
    // call's own promise settles; before the fix, turns 2 and 3 handed out a released URL.
    for (let ticks = 0; ticks < 4; ticks += 1) {
      const { session, handle, file } = await openFile("12345");
      const releaseCreate = session.holdCreateUrl();
      const controller = new AbortController();

      const older = file.url({ signal: controller.signal }).then(
        (url) => ({ url, released: [...session.releasedUrls] }),
        (error: unknown) => error,
      );
      await until(() => session.createUrlWaiting === 1);
      const newer = file.url({ refresh: true }).then(async (url) => {
        for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
        handle.dispose();
        return url;
      });
      await until(() => session.createUrlWaiting === 2);
      releaseCreate();

      await newer;
      const answer = await older;
      if (answer instanceof Error) {
        expect(answer).toMatchObject({ message: "The file tab was closed." });
      } else {
        const { url, released } = answer as { url: string; released: string[] };
        expect(released).not.toContain(url);
      }
    }
  });

  it("rejects an older caller that aborts while its answer settles", async () => {
    // Each count aborts in a later microtask turn, up to the one before the older call's own
    // promise settles; before the fix, turns 2 and 3 fulfilled the aborted call.
    for (let ticks = 0; ticks < 4; ticks += 1) {
      const { session, file } = await openFile("12345");
      const releaseCreate = session.holdCreateUrl();
      const controller = new AbortController();

      const older = file.url({ signal: controller.signal }).then(
        (url) => url,
        (error: unknown) => error,
      );
      await until(() => session.createUrlWaiting === 1);
      const newer = file.url({ refresh: true }).then(async (url) => {
        for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
        controller.abort();
        return url;
      });
      await until(() => session.createUrlWaiting === 2);
      releaseCreate();

      const shared = await newer;
      expect(await older).toMatchObject({ name: "AbortError" });
      // The newer caller's URL stays published.
      expect(session.releasedUrls).not.toContain(shared);
    }
  });

  it("keeps the current URL when a refresh aborts while its answer settles", async () => {
    // Each count aborts in a later microtask turn after the new URL is made; before the fix,
    // some turns rejected the refresh after it had already released the current URL.
    for (let ticks = 0; ticks < 6; ticks += 1) {
      const { session, file } = await openFile("12345");
      const current = await file.url();
      const releaseCreate = session.holdCreateUrl();
      const controller = new AbortController();

      const refresh = file.url({ refresh: true, signal: controller.signal }).then(
        (url) => url,
        (error: unknown) => error,
      );
      await until(() => session.createUrlWaiting === 1);
      releaseCreate();
      for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
      controller.abort();

      const answer = await refresh;
      if (answer instanceof Error) {
        expect(answer).toMatchObject({ name: "AbortError" });
        expect(session.releasedUrls).not.toContain(current);
        expect(await file.url()).toBe(current);
      } else {
        expect(session.releasedUrls).toEqual([current]);
      }
    }
  });

  it("never hands an older caller a URL that a later refresh released while its answer settled", async () => {
    // The older call borrows the published URL, and a later refresh publishes in a later microtask
    // turn while that answer settles; before the fix, some turns handed out the released URL.
    // A refresh that resolves after the answer may release it, so the check reads the released
    // URLs in the same turn the older call settles, through the handle's own settle step.
    for (let ticks = 0; ticks < 8; ticks += 1) {
      const { session, handle, file } = await openFile("12345");
      const settling = handle as unknown as {
        settleUrl: (request: number, ...rest: unknown[]) => string;
      };
      const settleUrl = settling.settleUrl.bind(handle);
      let handedOut: { url: string; released: string[] } | null = null;
      settling.settleUrl = (request, ...rest) => {
        const url = settleUrl(request, ...rest);
        if (request === 1) handedOut = { url, released: [...session.releasedUrls] };
        return url;
      };
      const releaseOlder = session.holdCreateUrl();
      const older = file.url().catch((error: unknown) => error);
      await until(() => session.createUrlWaiting === 1);
      const releaseRead = session.deferNextRead();
      const controller = new AbortController();
      const aborted = file.url({ refresh: true, signal: controller.signal }).catch(() => undefined);
      await until(() => session.reads.length === 2);
      releaseOlder();
      await until(() => session.createdUrls.length === 1);
      await settle();
      await file.url({ refresh: true });
      const releaseLatest = session.holdCreateUrl();
      const latest = file.url({ refresh: true });
      await until(() => session.createUrlWaiting === 1);
      controller.abort();
      releaseRead();
      for (let tick = 0; tick < ticks; tick += 1) await Promise.resolve();
      releaseLatest();
      await Promise.all([aborted, latest]);

      const answer = await older;
      if (answer instanceof Error) throw answer;
      expect(handedOut).not.toBeNull();
      const { url, released } = handedOut as unknown as { url: string; released: string[] };
      expect(url).toBe(answer);
      expect(released).not.toContain(url);
    }
  });

  it("releases a URL made after its caller aborted, and keeps none of it", async () => {
    const { session, file } = await openFile("12345");
    const release = session.holdCreateUrl();
    const controller = new AbortController();
    const reason = new Error("cancelled by the viewer");

    const url = file.url({ signal: controller.signal }).catch((error: unknown) => error);
    await until(() => session.createUrlWaiting === 1);
    controller.abort(reason);
    release();

    expect(await url).toBe(reason);
    expect(session.createdUrls).toHaveLength(1);
    expect(session.releasedUrls).toEqual(session.createdUrls);
    const next = await file.url();
    expect(next).not.toBe(session.createdUrls[0]);
    expect(session.createdUrls).toHaveLength(2);
  });
});
