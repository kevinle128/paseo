import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { WebSocket, type RawData } from "ws";
import {
  decodeFileTransferFrame,
  FileTransferOpcode,
} from "@getpaseo/protocol/binary-frames/index";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "./test-utils/index.js";
import { WSOutboundMessageSchema, type WSOutboundMessage } from "./messages.js";

const TEST_TIMEOUT_MS = 30_000;
const FILE_SIZE = 8 * 1024 * 1024 + 123;

let daemon: TestPaseoDaemon | undefined;
const temporaryDirectories: string[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  await daemon?.close();
  daemon = undefined;
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

test(
  "a large file stays ordered, source-scoped, and does not block another socket",
  async () => {
    const cwd = mkdtempSync(join(tmpdir(), "paseo-large-file-transfer-"));
    temporaryDirectories.push(cwd);
    const expected = Buffer.alloc(FILE_SIZE);
    for (let index = 0; index < expected.length; index += 1) expected[index] = index % 251;
    writeFileSync(join(cwd, "large.bin"), expected);

    daemon = await createTestPaseoDaemon();
    const source = await connectSocket(daemon.port, "shared-file-client");
    const unrelated = await connectSocket(daemon.port, "shared-file-client");
    sockets.push(source, unrelated);

    let unrelatedBinaryFrames = 0;
    unrelated.on("message", (_data, isBinary) => {
      if (isBinary) unrelatedBinaryFrames += 1;
    });

    const transfer = receiveFileTransfer(source, "req-large-file");
    source.send(
      JSON.stringify({
        type: "session",
        message: {
          type: "file_explorer_request",
          cwd,
          path: "large.bin",
          mode: "file",
          acceptBinary: true,
          requestId: "req-large-file",
        },
      }),
    );

    await sendAndWait(
      unrelated,
      {
        type: "session",
        message: { type: "ping", requestId: "req-unrelated", clientSentAt: 1 },
      },
      (message) =>
        message.type === "session" &&
        message.message.type === "pong" &&
        message.message.payload.requestId === "req-unrelated",
    );

    const frames = await transfer;
    const chunks = frames.flatMap((frame) =>
      frame.opcode === FileTransferOpcode.FileChunk ? [frame.payload] : [],
    );
    expect(frames[0]?.opcode).toBe(FileTransferOpcode.FileBegin);
    expect(frames.at(-1)?.opcode).toBe(FileTransferOpcode.FileEnd);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.byteLength <= 256 * 1024)).toBe(true);
    expect(Buffer.compare(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))), expected)).toBe(
      0,
    );
    expect(source.readyState).toBe(WebSocket.OPEN);
    expect(unrelated.readyState).toBe(WebSocket.OPEN);
    expect(unrelatedBinaryFrames).toBe(0);
  },
  TEST_TIMEOUT_MS,
);

describe("range reads against a real daemon", () => {
  const RANGE_FILE_SIZE = 9 * 1024 * 1024 + 17;
  const MAX_RANGE = 4 * 1024 * 1024;

  async function openRangeFixture() {
    const { createHostClient } = await import("@getpaseo/client/node");
    const cwd = mkdtempSync(join(tmpdir(), "paseo-file-range-"));
    temporaryDirectories.push(cwd);
    const content = Buffer.alloc(RANGE_FILE_SIZE);
    for (let index = 0; index < content.length; index += 1) content[index] = index % 251;
    writeFileSync(join(cwd, "big.bin"), content);
    daemon = await createTestPaseoDaemon();
    const client = createHostClient(`127.0.0.1:${daemon.port}`, {
      clientId: "range-reader",
      reconnect: { enabled: false },
    });
    await client.connect();
    return { client, cwd, content };
  }

  test(
    "the daemon advertises the capability and delivers a full 4 MiB range as ordered binary frames",
    async () => {
      const { client, cwd, content } = await openRangeFixture();
      try {
        expect(client.getLastServerInfoMessage()?.features?.fileReadRange).toBe(true);

        const range = await client.readFileRange({
          cwd,
          path: "big.bin",
          offset: 1000,
          length: MAX_RANGE,
        });

        expect(range.size).toBe(RANGE_FILE_SIZE);
        expect(range.bytes.byteLength).toBe(MAX_RANGE);
        expect(
          Buffer.compare(Buffer.from(range.bytes), content.subarray(1000, 1000 + MAX_RANGE)),
        ).toBe(0);
      } finally {
        await client.close();
      }
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "concurrent ranges each return their own bytes, and the last range is cut at the end",
    async () => {
      const { client, cwd, content } = await openRangeFixture();
      try {
        const offsets = [0, MAX_RANGE, 2 * MAX_RANGE, RANGE_FILE_SIZE - 100];
        const ranges = await Promise.all(
          offsets.map((offset) =>
            client.readFileRange({ cwd, path: "big.bin", offset, length: MAX_RANGE }),
          ),
        );

        ranges.forEach((range, index) => {
          const offset = offsets[index]!;
          const expected = content.subarray(offset, offset + MAX_RANGE);
          expect(range.bytes.byteLength).toBe(expected.byteLength);
          expect(Buffer.compare(Buffer.from(range.bytes), expected)).toBe(0);
        });
        expect(ranges[3]!.bytes.byteLength).toBe(100);
        expect(new Set(ranges.map((range) => range.revision)).size).toBe(1);
      } finally {
        await client.close();
      }
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "an offset past the end returns no bytes and the size",
    async () => {
      const { client, cwd } = await openRangeFixture();
      try {
        const range = await client.readFileRange({
          cwd,
          path: "big.bin",
          offset: RANGE_FILE_SIZE + 5,
          length: 10,
        });
        expect(range.bytes.byteLength).toBe(0);
        expect(range.size).toBe(RANGE_FILE_SIZE);
      } finally {
        await client.close();
      }
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "a rewrite after the first range fails the next range with file_changed and the new revision",
    async () => {
      const { client, cwd } = await openRangeFixture();
      try {
        const first = await client.readFileRange({ cwd, path: "big.bin", offset: 0, length: 16 });
        writeFileSync(join(cwd, "big.bin"), Buffer.alloc(RANGE_FILE_SIZE + 1, 9));

        const error = await client
          .readFileRange({
            cwd,
            path: "big.bin",
            offset: 16,
            length: 16,
            expectedRevision: first.revision,
          })
          .catch((caught: unknown) => caught);

        expect(error).toMatchObject({
          name: "FileRangeError",
          code: "file_changed",
          size: RANGE_FILE_SIZE + 1,
        });
        expect((error as { revision: string }).revision).not.toBe(first.revision);
        expect(statSync(join(cwd, "big.bin")).size).toBe(RANGE_FILE_SIZE + 1);

        const restarted = await client.readFileRange({
          cwd,
          path: "big.bin",
          offset: 0,
          length: 4,
          expectedRevision: (error as { revision: string }).revision,
        });
        expect(Array.from(restarted.bytes)).toEqual([9, 9, 9, 9]);
      } finally {
        await client.close();
      }
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "invalid ranges and a missing file are refused with their codes",
    async () => {
      const { client, cwd } = await openRangeFixture();
      try {
        const refusal = (input: { path?: string; offset: number; length: number }) =>
          client
            .readFileRange({ cwd, path: input.path ?? "big.bin", ...input })
            .catch((caught: unknown) => caught);

        expect(await refusal({ offset: -1, length: 4 })).toMatchObject({ code: "invalid_range" });
        expect(await refusal({ offset: 0, length: MAX_RANGE + 1 })).toMatchObject({
          code: "invalid_range",
        });
        expect(await refusal({ offset: 0, length: 0 })).toMatchObject({ code: "invalid_range" });
        expect(await refusal({ path: "gone.bin", offset: 0, length: 4 })).toMatchObject({
          code: "not_found",
        });
      } finally {
        await client.close();
      }
    },
    TEST_TIMEOUT_MS,
  );
});

async function connectSocket(
  port: number,
  clientId: string,
  capabilities?: Record<string, unknown>,
): Promise<WebSocket> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  await sendAndWait(
    socket,
    { type: "hello", clientId, clientType: "browser", protocolVersion: 1, capabilities },
    (message) =>
      message.type === "session" &&
      message.message.type === "status" &&
      message.message.payload.status === "server_info",
  );
  return socket;
}

function receiveFileTransfer(source: WebSocket, requestId: string) {
  return new Promise<NonNullable<ReturnType<typeof decodeFileTransferFrame>>[]>(
    (resolve, reject) => {
      const frames: NonNullable<ReturnType<typeof decodeFileTransferFrame>>[] = [];
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error("Timed out waiting for file transfer"));
      }, TEST_TIMEOUT_MS);
      const onMessage = (data: RawData, isBinary: boolean) => {
        if (!isBinary) return;
        const frame = decodeFileTransferFrame(new Uint8Array(data as Buffer));
        if (!frame || frame.requestId !== requestId) return;
        frames.push(frame);
        if (frame.opcode === FileTransferOpcode.FileEnd) {
          cleanup();
          resolve(frames);
        }
      };
      const onClose = () => {
        cleanup();
        reject(new Error("Socket closed during file transfer"));
      };
      const cleanup = () => {
        clearTimeout(timeout);
        source.off("message", onMessage);
        source.off("close", onClose);
      };
      source.on("message", onMessage);
      source.on("close", onClose);
    },
  );
}

function sendAndWait(
  socket: WebSocket,
  message: unknown,
  matches: (message: WSOutboundMessage) => boolean,
): Promise<WSOutboundMessage> {
  const response = new Promise<WSOutboundMessage>((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out waiting for WebSocket message"));
    }, TEST_TIMEOUT_MS);
    const onMessage = (data: RawData, isBinary: boolean) => {
      if (isBinary) return;
      const parsed = WSOutboundMessageSchema.safeParse(JSON.parse(data.toString()));
      if (!parsed.success || !matches(parsed.data)) return;
      cleanup();
      resolve(parsed.data);
    };
    const cleanup = () => {
      clearTimeout(timeout);
      socket.off("message", onMessage);
    };
    socket.on("message", onMessage);
  });
  socket.send(JSON.stringify(message));
  return response;
}

test("an awaited timeline framing overflow closes the actual daemon socket", async () => {
  const { createHostClient } = await import("@getpaseo/client/node");
  const { createPaseoApi } = await import("@getpaseo/client");
  const { default: pino } = await import("pino");
  const { Writable } = await import("node:stream");
  const messages: string[] = [];
  const logger = pino(
    { level: "warn" },
    new Writable({
      write(chunk, _encoding, done) {
        messages.push(JSON.parse(chunk.toString()).msg);
        done();
      },
    }),
  );
  daemon = await createTestPaseoDaemon({ logger });
  const client = createHostClient(`127.0.0.1:${daemon.port}`, {
    clientId: "framing-seed",
    reconnect: { enabled: false },
  });
  await client.connect();
  const api = createPaseoApi(client);
  try {
    const workspace = await api.workspaces.create({
      source: { kind: "directory", path: daemon.staticDir },
    });
    const agents = [];
    const text = "x".repeat(240 * 1024);
    for (const [index, rows] of [350, 90].entries()) {
      const agent = await workspace.agents.create({
        config: { provider: "claude/claude-test", modeId: "full-access" },
        title: `Framing overflow ${index}`,
      });
      agents.push(agent.id);
      for (let row = 0; row < rows; row++)
        await daemon.daemon.agentManager.appendTimelineItem(agent.id, {
          type: "user_message",
          text,
        });
    }
    const source = await connectSocket(daemon.port, "framing-overflow", {
      binary_chunking_v1: true,
    });
    sockets.push(source);
    const closed = new Promise<void>((resolve) => source.once("close", () => resolve()));
    const firstChunk = new Promise<void>((resolve) => {
      const listener = (data: RawData, binary: boolean) => {
        if (!binary || (data as Buffer)[0] !== 0x31) return;
        source.off("message", listener);
        source.pause();
        resolve();
      };
      source.on("message", listener);
    });
    const fetch = (agentId: string, requestId: string) =>
      source.send(
        JSON.stringify({
          type: "session",
          message: {
            type: "fetch_agent_timeline_request",
            requestId,
            agentId,
            direction: "tail",
            projection: "canonical",
            limit: 0,
          },
        }),
      );
    fetch(agents[0]!, "first");
    await firstChunk;
    fetch(agents[1]!, "overflow");
    await expect
      .poll(() => messages.includes("Closing physical WebSocket after outbound framing failure"), {
        timeout: 15000,
      })
      .toBe(true);
    expect(messages).not.toContain("Closing physical WebSocket at outbound high-water mark");
    source.resume();
    await closed;
  } finally {
    await api.dispose();
    await client.close();
  }
}, 60000);

test("malformed chunk metadata closes the daemon socket with a protocol error", async () => {
  daemon = await createTestPaseoDaemon();
  const source = await connectSocket(daemon.port, "invalid-framing", { binary_chunking_v1: true });
  sockets.push(source);
  const closed = new Promise<number>((resolve) => source.once("close", (code) => resolve(code)));
  source.send(new Uint8Array([0x31, 2, 0, 3, 65]));
  expect(await closed).toBe(1002);
});
