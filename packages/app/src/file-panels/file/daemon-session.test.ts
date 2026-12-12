import {
  FileRangeError,
  FileTooLargeError,
  type DaemonClient,
} from "@getpaseo/client/internal/daemon-client";
import {
  PluginFileConflictError,
  PluginFileDeletedError,
  PluginFileTooLargeError,
} from "@getpaseo/plugin/client";
import { describe, expect, it } from "vitest";
import { createDaemonFileSession, type DaemonFileFeatures } from "./daemon-session";

const target = { cwd: "/repo", path: "big.log" };
const supported: DaemonFileFeatures = {
  workspaceFileEditing: true,
  fileByteWrites: true,
  fileReadRange: true,
};

/** A client that answers range reads from a script, and records what it was asked. */
function scriptedClient(answer: () => Promise<unknown>) {
  const asked: unknown[] = [];
  const readCalls: unknown[][] = [];
  const client = {
    readFileRange: (input: unknown) => {
      asked.push(input);
      return answer();
    },
    readFile: (...args: unknown[]) => {
      readCalls.push(args);
      return answer();
    },
  } as unknown as DaemonClient;
  return { client, asked, readCalls };
}

describe("createDaemonFileSession readRange", () => {
  it("asks an old host to update, without sending the request", async () => {
    const { client, asked } = scriptedClient(async () => ({}));
    const session = createDaemonFileSession(client, { ...supported, fileReadRange: false });

    await expect(session.readRange({ target, offset: 0, length: 10 })).rejects.toThrow(
      "Update the host to read large files.",
    );
    expect(asked).toEqual([]);
  });

  it("passes the range, the expected revision and the signal to the client", async () => {
    const range = { bytes: new Uint8Array([1]), size: 5, modifiedAt: "t", revision: "r" };
    const { client, asked } = scriptedClient(async () => range);
    const session = createDaemonFileSession(client, supported);
    const signal = new AbortController().signal;

    await expect(
      session.readRange({ target, offset: 3, length: 1, expectedRevision: "r0", signal }),
    ).resolves.toBe(range);
    expect(asked).toEqual([
      { cwd: "/repo", path: "big.log", offset: 3, length: 1, expectedRevision: "r0", signal },
    ]);
  });

  it("reports a changed file and a deleted file as the plugin errors", async () => {
    const refuse = (code: string) =>
      createDaemonFileSession(
        scriptedClient(async () => {
          throw new FileRangeError({ code });
        }).client,
        supported,
      ).readRange({ target, offset: 0, length: 10 });

    await expect(refuse("file_changed")).rejects.toBeInstanceOf(PluginFileConflictError);
    await expect(refuse("not_found")).rejects.toBeInstanceOf(PluginFileDeletedError);
    await expect(refuse("invalid_range")).rejects.toBeInstanceOf(FileRangeError);
  });
});

describe("createDaemonFileSession read", () => {
  const file = { bytes: new Uint8Array([1]), size: 1, modifiedAt: "t", revision: "r" };

  it("lifts the cap and the time limit for Infinity", async () => {
    const { client, readCalls } = scriptedClient(async () => file);
    const session = createDaemonFileSession(client, supported);
    const signal = new AbortController().signal;

    await session.read(target, { maxBytes: Infinity, signal });

    expect(readCalls).toEqual([["/repo", "big.log", undefined, undefined, 0, signal]]);
  });

  it("passes a finite cap and the signal, with no time limit", async () => {
    const { client, readCalls } = scriptedClient(async () => file);
    const session = createDaemonFileSession(client, supported);
    const signal = new AbortController().signal;

    await session.read(target, { maxBytes: 10, signal });

    expect(readCalls).toEqual([["/repo", "big.log", undefined, 10, 0, signal]]);
  });

  it("keeps the default time limit for the deletion check", async () => {
    const { client, readCalls } = scriptedClient(async () => file);
    const session = createDaemonFileSession(client, supported);

    await session.read(target, { maxBytes: 1, defaultTimeout: true });

    expect(readCalls).toEqual([["/repo", "big.log", undefined, 1, undefined, undefined]]);
  });

  it("keeps today's request for a read without options", async () => {
    const { client, readCalls } = scriptedClient(async () => file);
    const session = createDaemonFileSession(client, supported);

    await session.read(target);

    expect(readCalls).toEqual([["/repo", "big.log", undefined, undefined, undefined, undefined]]);
  });

  it("reports a file past the cap as a PluginFileTooLargeError with the size", async () => {
    const { client } = scriptedClient(async () => {
      throw new FileTooLargeError(50);
    });
    const session = createDaemonFileSession(client, supported);

    const refused = await session.read(target, { maxBytes: 10 }).catch((error: unknown) => error);

    expect(refused).toBeInstanceOf(PluginFileTooLargeError);
    expect(refused).toMatchObject({ sizeBytes: 50, maxBytes: 10 });
  });
});
