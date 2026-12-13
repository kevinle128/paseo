import { PluginFileConflictError } from "@getpaseo/plugin/client";
import { describe, expect, it } from "vitest";
import { FileHandle } from "../../file/handle";
import { InMemoryFileSession } from "../../file/testing";
import { FIRST_RANGE_BYTES, openRangeFeed, RANGE_BYTES } from "./range-feed";

const MIB = 1024 * 1024;

async function openFile(bytes: Uint8Array) {
  const session = new InMemoryFileSession();
  session.put("big.log", bytes);
  const handle = new FileHandle(session, { cwd: "/repo", path: "big.log" }, "/repo/big.log");
  handle.setObserving(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { session, file: handle.file };
}

function patterned(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index++) bytes[index] = index % 251;
  return bytes;
}

async function drain(feed: Awaited<ReturnType<typeof openRangeFeed>>) {
  const ranges: Uint8Array[] = [feed.first];
  for (let next = await feed.next(); next !== null; next = await feed.next()) ranges.push(next);
  return ranges;
}

function joined(ranges: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(ranges.reduce((sum, range) => sum + range.length, 0));
  let offset = 0;
  for (const range of ranges) {
    bytes.set(range, offset);
    offset += range.length;
  }
  return bytes;
}

describe("openRangeFeed", () => {
  it("reads a 10 MiB file as a first range and ranges of at most 4 MiB", async () => {
    const content = patterned(10 * MIB);
    const { file } = await openFile(content);

    const feed = await openRangeFeed(file, {
      maxBytes: Infinity,
      signal: new AbortController().signal,
    });
    const ranges = await drain(feed);

    expect(feed.sizeBytes).toBe(10 * MIB);
    expect(ranges.map((range) => range.length)).toEqual([
      FIRST_RANGE_BYTES,
      RANGE_BYTES,
      RANGE_BYTES,
      10 * MIB - FIRST_RANGE_BYTES - 2 * RANGE_BYTES,
    ]);
    // toEqual walks a 10 MiB array element by element; the comparison is by bytes instead.
    expect(Buffer.from(joined(ranges)).equals(content)).toBe(true);
  });

  it("stops one byte past the cap so the reader can see the overflow", async () => {
    const { file } = await openFile(patterned(10 * MIB));

    const feed = await openRangeFeed(file, {
      maxBytes: 1_000_000,
      signal: new AbortController().signal,
    });

    expect(joined(await drain(feed)).length).toBe(1_000_001);
  });

  it("rejects the next range when a new version was written", async () => {
    const { session, file } = await openFile(patterned(10 * MIB));
    const feed = await openRangeFeed(file, {
      maxBytes: Infinity,
      signal: new AbortController().signal,
    });

    session.put("big.log", patterned(10 * MIB));

    await expect(feed.next()).rejects.toBeInstanceOf(PluginFileConflictError);
  });

  it("rejects with the abort reason once the signal aborts", async () => {
    const { file } = await openFile(patterned(10 * MIB));
    const controller = new AbortController();
    const feed = await openRangeFeed(file, { maxBytes: Infinity, signal: controller.signal });

    controller.abort(new Error("stopped"));

    await expect(feed.next()).rejects.toThrow("stopped");
  });

  it("returns an empty file as one empty range", async () => {
    const { file } = await openFile(new Uint8Array(0));

    const feed = await openRangeFeed(file, {
      maxBytes: Infinity,
      signal: new AbortController().signal,
    });

    expect(feed.first.length).toBe(0);
    expect(feed.sizeBytes).toBe(0);
    expect(await feed.next()).toBeNull();
  });
});
