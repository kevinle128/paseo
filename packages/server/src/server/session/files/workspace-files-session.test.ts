import { SessionDelivery } from "../owned-subscriptions/index.js";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { isPlatform } from "../../../test-utils/platform.js";
import pino from "pino";
import {
  decodeFileTransferFrame,
  encodeFileTransferFrame,
  FileTransferOpcode,
  type FileTransferFrame,
} from "@getpaseo/protocol/binary-frames/index";
import {
  WorkspaceFilesSession,
  type WorkspaceFilesSessionHost,
} from "./workspace-files-session.js";
import { DownloadTokenStore } from "../../file-download/token-store.js";
import { DaemonStateGuard } from "../../daemon-state-guard.js";
import type { SessionOutboundMessage } from "../../messages.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function makeSubsystem(
  options: {
    hasBinaryChannel?: boolean;
    emitBinary?: (frame: Uint8Array) => Promise<void> | void;
    paseoHome?: string;
    worktreesRoot?: string;
    canAccessDaemonState?: () => boolean;
  } = {},
) {
  const emitted: SessionOutboundMessage[] = [];
  const binary: Uint8Array[] = [];
  // Every outbound item in send order, to assert frames precede the response.
  const events: string[] = [];
  let hasBinary = options.hasBinaryChannel ?? false;
  const host: WorkspaceFilesSessionHost = {
    emit: (msg) => {
      events.push(msg.type);
      emitted.push(msg);
    },
    emitBinary: async (frame) => {
      events.push("frame");
      binary.push(frame);
      await options.emitBinary?.(frame);
    },
    hasBinaryChannel: () => hasBinary,
  };
  const paseoHome = options.paseoHome ?? makeDir("workspace-files-home-");
  const subsystem = new WorkspaceFilesSession({
    host,
    downloadTokenStore: new DownloadTokenStore({ ttlMs: 60_000 }),
    paseoHome,
    daemonState: new DaemonStateGuard({
      paseoHome,
      worktreesRoot: options.worktreesRoot,
      canAccessDaemonState: options.canAccessDaemonState,
    }),
    logger: pino({ level: "silent" }),
  });
  return {
    subsystem,
    emitted,
    binary,
    events,
    paseoHome,
    setHasBinary: (value: boolean) => {
      hasBinary = value;
    },
  };
}

function decodeFrames(binary: Uint8Array[]) {
  return binary.map(decodeFileTransferFrame);
}

function frameOpcodes(binary: Uint8Array[]) {
  return decodeFrames(binary).map(opcodeOf);
}

function opcodeOf(frame: FileTransferFrame | null) {
  return frame?.opcode;
}

function requestIdOf(frame: FileTransferFrame | null) {
  return frame?.requestId;
}

function chunkPayloads(frames: Array<FileTransferFrame | null>) {
  return frames.flatMap(chunkPayloadOf);
}

function chunkPayloadOf(frame: FileTransferFrame | null) {
  return frame?.opcode === FileTransferOpcode.FileChunk ? [frame.payload] : [];
}

function uploadFrame(args: Parameters<typeof encodeFileTransferFrame>[0]): FileTransferFrame {
  const frame = decodeFileTransferFrame(encodeFileTransferFrame(args));
  if (!frame) {
    throw new Error("Expected a file transfer frame");
  }
  return frame;
}

describe("WorkspaceFilesSession", () => {
  test("creates an entry and emits the complete success response", async () => {
    const cwd = makeDir("workspace-files-create-");
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileEntryCreateRequest({
      type: "fs.entry.create.request",
      cwd,
      parentPath: ".",
      name: "notes.txt",
      kind: "file",
      requestId: "req-create",
    });

    expect(existsSync(join(cwd, "notes.txt"))).toBe(true);
    expect(emitted).toEqual([
      {
        type: "fs.entry.create.response",
        payload: {
          cwd,
          parentPath: ".",
          path: "notes.txt",
          success: true,
          error: null,
          requestId: "req-create",
        },
      },
    ]);
  });

  test("passes entry creation errors through in the response", async () => {
    const cwd = makeDir("workspace-files-create-error-");
    writeFileSync(join(cwd, "notes.txt"), "existing");
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileEntryCreateRequest({
      type: "fs.entry.create.request",
      cwd,
      parentPath: ".",
      name: "notes.txt",
      kind: "file",
      requestId: "req-create-error",
    });

    expect(emitted).toEqual([
      {
        type: "fs.entry.create.response",
        payload: {
          cwd,
          parentPath: ".",
          path: null,
          success: false,
          error: '"notes.txt" already exists',
          requestId: "req-create-error",
        },
      },
    ]);
  });

  test("renames an entry and emits the resulting path", async () => {
    const cwd = makeDir("workspace-files-rename-");
    writeFileSync(join(cwd, "notes.txt"), "rename me");
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileEntryRenameRequest({
      type: "fs.entry.rename.request",
      cwd,
      path: "notes.txt",
      name: "renamed.txt",
      requestId: "req-rename",
    });

    expect(existsSync(join(cwd, "notes.txt"))).toBe(false);
    expect(existsSync(join(cwd, "renamed.txt"))).toBe(true);
    expect(emitted).toEqual([
      {
        type: "fs.entry.rename.response",
        payload: {
          cwd,
          path: "notes.txt",
          renamedPath: "renamed.txt",
          success: true,
          error: null,
          requestId: "req-rename",
        },
      },
    ]);
  });

  test("passes entry rename errors through in the response", async () => {
    const cwd = makeDir("workspace-files-rename-error-");
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileEntryRenameRequest({
      type: "fs.entry.rename.request",
      cwd,
      path: "missing.txt",
      name: "renamed.txt",
      requestId: "req-rename-error",
    });

    expect(emitted).toEqual([
      {
        type: "fs.entry.rename.response",
        payload: {
          cwd,
          path: "missing.txt",
          renamedPath: null,
          success: false,
          error: "File or folder no longer exists",
          requestId: "req-rename-error",
        },
      },
    ]);
  });

  test("duplicates an entry and emits the resulting path", async () => {
    const cwd = makeDir("workspace-files-duplicate-");
    writeFileSync(join(cwd, "notes.txt"), "duplicate me");
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileEntryDuplicateRequest({
      type: "fs.entry.duplicate.request",
      cwd,
      path: "notes.txt",
      requestId: "req-duplicate",
    });

    expect(readFileSync(join(cwd, "notes copy.txt"), "utf8")).toBe("duplicate me");
    expect(emitted).toEqual([
      {
        type: "fs.entry.duplicate.response",
        payload: {
          cwd,
          path: "notes.txt",
          duplicatedPath: "notes copy.txt",
          success: true,
          error: null,
          requestId: "req-duplicate",
        },
      },
    ]);
  });

  test("passes entry duplication errors through in the response", async () => {
    const cwd = makeDir("workspace-files-duplicate-error-");
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileEntryDuplicateRequest({
      type: "fs.entry.duplicate.request",
      cwd,
      path: "missing.txt",
      requestId: "req-duplicate-error",
    });

    expect(emitted).toEqual([
      {
        type: "fs.entry.duplicate.response",
        payload: {
          cwd,
          path: "missing.txt",
          duplicatedPath: null,
          success: false,
          error: "File or folder no longer exists",
          requestId: "req-duplicate-error",
        },
      },
    ]);
  });

  test("deletes an entry and emits the complete success response", async () => {
    const cwd = makeDir("workspace-files-delete-");
    writeFileSync(join(cwd, "notes.txt"), "delete me");
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileEntryDeleteRequest({
      type: "fs.entry.delete.request",
      cwd,
      path: "notes.txt",
      requestId: "req-delete",
    });

    expect(existsSync(join(cwd, "notes.txt"))).toBe(false);
    expect(emitted).toEqual([
      {
        type: "fs.entry.delete.response",
        payload: {
          cwd,
          path: "notes.txt",
          success: true,
          error: null,
          requestId: "req-delete",
        },
      },
    ]);
  });

  test("passes entry deletion errors through in the response", async () => {
    const cwd = makeDir("workspace-files-delete-error-");
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileEntryDeleteRequest({
      type: "fs.entry.delete.request",
      cwd,
      path: "missing.txt",
      requestId: "req-delete-error",
    });

    expect(emitted).toEqual([
      {
        type: "fs.entry.delete.response",
        payload: {
          cwd,
          path: "missing.txt",
          success: false,
          error: "File or folder no longer exists",
          requestId: "req-delete-error",
        },
      },
    ]);
  });

  test("lists directory entries", async () => {
    const cwd = makeDir("workspace-files-list-");
    writeFileSync(join(cwd, "a.txt"), "alpha");
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: ".",
      mode: "list",
      requestId: "req-list",
    });

    expect(emitted).toHaveLength(1);
    const message = emitted[0];
    if (message.type !== "file_explorer_response") {
      throw new Error(`expected file_explorer_response, got ${message.type}`);
    }
    expect(message.payload.error).toBeNull();
    expect(message.payload.directory).not.toBeNull();
  });

  test("reads file content inline when the client has no binary channel", async () => {
    const cwd = makeDir("workspace-files-read-");
    writeFileSync(join(cwd, "notes.txt"), "hello world");
    const { subsystem, emitted, binary } = makeSubsystem({ hasBinaryChannel: false });

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: "notes.txt",
      mode: "file",
      requestId: "req-read",
      acceptBinary: true,
    });

    expect(binary).toEqual([]);
    expect(emitted).toHaveLength(1);
    const message = emitted[0];
    if (message.type !== "file_explorer_response") {
      throw new Error(`expected file_explorer_response, got ${message.type}`);
    }
    expect(message.payload.error).toBeNull();
    expect(message.payload.file).not.toBeNull();
  });

  test("streams binary frames when the client accepts binary and has a channel", async () => {
    const cwd = makeDir("workspace-files-binary-");
    writeFileSync(join(cwd, "notes.txt"), "hello world");
    const { subsystem, emitted, binary } = makeSubsystem({ hasBinaryChannel: true });

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: "notes.txt",
      mode: "file",
      requestId: "req-binary",
      acceptBinary: true,
    });

    expect(emitted).toEqual([]);
    expect(binary).toHaveLength(3);
    const opcodes = binary.map((frame) => decodeFileTransferFrame(frame)?.opcode);
    expect(opcodes).toEqual([
      FileTransferOpcode.FileBegin,
      FileTransferOpcode.FileChunk,
      FileTransferOpcode.FileEnd,
    ]);
  });

  test("rejects an over-budget file before opening a binary transfer", async () => {
    const cwd = makeDir("workspace-files-read-budget-");
    writeFileSync(join(cwd, "notes.txt"), "hello world");
    const { subsystem, emitted, binary } = makeSubsystem({ hasBinaryChannel: true });

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: "notes.txt",
      mode: "file",
      requestId: "req-read-budget",
      acceptBinary: true,
      maxBytes: 5,
    });

    expect(binary).toEqual([]);
    expect(emitted).toEqual([
      expect.objectContaining({
        type: "file_explorer_response",
        payload: expect.objectContaining({ error: "File is too large to display" }),
      }),
    ]);
  });

  test("streams a real file larger than the socket limit as paced ordered chunks", async () => {
    const cwd = makeDir("workspace-files-large-binary-");
    const fileBytes = Buffer.alloc(8 * 1024 * 1024 + 123);
    for (let index = 0; index < fileBytes.length; index += 1) {
      fileBytes[index] = index % 251;
    }
    writeFileSync(join(cwd, "large.bin"), fileBytes);

    let releaseFirstChunk: (() => void) | undefined;
    const firstChunkSent = new Promise<void>((resolve) => {
      releaseFirstChunk = resolve;
    });
    let chunkSends = 0;
    const { subsystem, emitted, binary } = makeSubsystem({
      hasBinaryChannel: true,
      emitBinary: async (frame) => {
        if (decodeFileTransferFrame(frame)?.opcode !== FileTransferOpcode.FileChunk) return;
        chunkSends += 1;
        if (chunkSends === 1) await firstChunkSent;
      },
    });

    const transfer = subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: "large.bin",
      mode: "file",
      requestId: "req-large-binary",
      acceptBinary: true,
    });

    await expect.poll(() => chunkSends).toBe(1);
    expect(binary.map((frame) => decodeFileTransferFrame(frame)?.opcode)).toEqual([
      FileTransferOpcode.FileBegin,
      FileTransferOpcode.FileChunk,
    ]);

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: ".",
      mode: "list",
      requestId: "req-unrelated-list",
    });
    expect(emitted).toEqual([
      expect.objectContaining({
        type: "file_explorer_response",
        payload: expect.objectContaining({ requestId: "req-unrelated-list", error: null }),
      }),
    ]);

    releaseFirstChunk?.();
    await transfer;

    const frames = binary.map((frame) => decodeFileTransferFrame(frame));
    const chunks = frames.flatMap((frame) =>
      frame?.opcode === FileTransferOpcode.FileChunk ? [frame.payload] : [],
    );
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.byteLength <= 256 * 1024)).toBe(true);
    expect(
      Buffer.compare(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))), fileBytes),
    ).toBe(0);
    expect(frames.at(0)?.opcode).toBe(FileTransferOpcode.FileBegin);
    expect(frames.at(-1)?.opcode).toBe(FileTransferOpcode.FileEnd);
    expect(emitted).toHaveLength(1);
  }, 30_000);

  describe("read range", () => {
    const range = (cwd: string, extra: Record<string, unknown> = {}) => ({
      type: "fs.file.read_range.request" as const,
      cwd,
      path: "data.bin",
      offset: 2,
      length: 4,
      requestId: "req-range",
      ...extra,
    });

    test("sends the bytes as frames, then the response", async () => {
      const cwd = makeDir("workspace-files-range-");
      writeFileSync(join(cwd, "data.bin"), "0123456789");
      const { subsystem, emitted, binary, events } = makeSubsystem({ hasBinaryChannel: true });

      await subsystem.handleFileReadRangeRequest(range(cwd));

      const frames = decodeFrames(binary);
      expect(frames.map(opcodeOf)).toEqual([
        FileTransferOpcode.FileBegin,
        FileTransferOpcode.FileChunk,
        FileTransferOpcode.FileEnd,
      ]);
      expect(new Set(frames.map(requestIdOf))).toEqual(new Set(["req-range"]));
      expect(frames[0]).toMatchObject({ metadata: { size: 4, encoding: "binary" } });
      expect(new TextDecoder().decode(frames[1]?.payload)).toBe("2345");
      expect(events).toEqual(["frame", "frame", "frame", "fs.file.read_range.response"]);
      expect(emitted).toEqual([
        {
          type: "fs.file.read_range.response",
          payload: {
            requestId: "req-range",
            size: 10,
            modifiedAt: expect.any(String),
            revision: expect.any(String),
            error: null,
          },
        },
      ]);
    });

    test("splits a large range into ordered chunks", async () => {
      const cwd = makeDir("workspace-files-range-large-");
      const content = Buffer.alloc(600 * 1024);
      for (let index = 0; index < content.length; index += 1) content[index] = index % 251;
      writeFileSync(join(cwd, "data.bin"), content);
      const { subsystem, binary } = makeSubsystem({ hasBinaryChannel: true });

      await subsystem.handleFileReadRangeRequest(range(cwd, { offset: 100, length: 500 * 1024 }));

      const chunks = chunkPayloads(decodeFrames(binary));
      expect(chunks.length).toBeGreaterThan(1);
      expect(Buffer.concat(chunks).equals(content.subarray(100, 100 + 500 * 1024))).toBe(true);
    });

    test("sends an empty transfer and the size for an offset past the end", async () => {
      const cwd = makeDir("workspace-files-range-eof-");
      writeFileSync(join(cwd, "data.bin"), "0123456789");
      const { subsystem, emitted, binary } = makeSubsystem({ hasBinaryChannel: true });

      await subsystem.handleFileReadRangeRequest(range(cwd, { offset: 10 }));

      expect(frameOpcodes(binary)).toEqual([
        FileTransferOpcode.FileBegin,
        FileTransferOpcode.FileEnd,
      ]);
      expect(emitted).toMatchObject([
        { type: "fs.file.read_range.response", payload: { size: 10, error: null } },
      ]);
    });

    test.each([
      ["a negative offset", { offset: -1 }],
      ["a fractional length", { length: 1.5 }],
      ["a zero length", { length: 0 }],
      ["a length over 4 MiB", { length: 4 * 1024 * 1024 + 1 }],
    ])("answers %s with invalid_range and no frames", async (_name, extra) => {
      const cwd = makeDir("workspace-files-range-invalid-");
      writeFileSync(join(cwd, "data.bin"), "0123456789");
      const { subsystem, emitted, binary } = makeSubsystem({ hasBinaryChannel: true });

      await subsystem.handleFileReadRangeRequest(range(cwd, extra));

      expect(binary).toEqual([]);
      expect(emitted).toMatchObject([
        {
          type: "fs.file.read_range.response",
          payload: { requestId: "req-range", error: { code: "invalid_range" } },
        },
      ]);
    });

    test("answers a stale expected revision with file_changed and the new revision, no frames", async () => {
      const cwd = makeDir("workspace-files-range-changed-");
      writeFileSync(join(cwd, "data.bin"), "0123456789");
      const { subsystem, emitted, binary } = makeSubsystem({ hasBinaryChannel: true });
      await subsystem.handleFileReadRangeRequest(range(cwd));
      const first = emitted[0];
      if (first?.type !== "fs.file.read_range.response") throw new Error("expected a response");
      emitted.length = 0;
      binary.length = 0;

      writeFileSync(join(cwd, "data.bin"), "0123456789abcdef");
      await subsystem.handleFileReadRangeRequest(
        range(cwd, { expectedRevision: first.payload.revision }),
      );

      expect(binary).toEqual([]);
      expect(emitted).toMatchObject([
        {
          type: "fs.file.read_range.response",
          payload: { size: 16, error: { code: "file_changed" } },
        },
      ]);
      const changed = emitted[0];
      if (changed?.type !== "fs.file.read_range.response") throw new Error("expected a response");
      expect(changed.payload.revision).toEqual(expect.any(String));
      expect(changed.payload.revision).not.toBe(first.payload.revision);
    });

    test("answers a missing file with not_found", async () => {
      const cwd = makeDir("workspace-files-range-missing-");
      const { subsystem, emitted, binary } = makeSubsystem({ hasBinaryChannel: true });

      await subsystem.handleFileReadRangeRequest(range(cwd, { path: "gone.bin" }));

      expect(binary).toEqual([]);
      expect(emitted).toEqual([
        {
          type: "fs.file.read_range.response",
          payload: { requestId: "req-range", error: { code: "not_found" } },
        },
      ]);
    });

    test("refuses a path outside the workspace", async () => {
      const cwd = makeDir("workspace-files-range-outside-");
      const { subsystem, emitted } = makeSubsystem({ hasBinaryChannel: true });

      await subsystem.handleFileReadRangeRequest(range(cwd, { path: "../outside.bin" }));

      expect(emitted).toMatchObject([
        {
          type: "fs.file.read_range.response",
          payload: {
            error: { code: "read_failed", message: "Access outside of workspace is not allowed" },
          },
        },
      ]);
    });

    test("refuses an empty cwd and a connection without a binary channel", async () => {
      const cwd = makeDir("workspace-files-range-channel-");
      writeFileSync(join(cwd, "data.bin"), "0123456789");
      const { subsystem, emitted, binary } = makeSubsystem({ hasBinaryChannel: false });

      await subsystem.handleFileReadRangeRequest(range("  "));
      await subsystem.handleFileReadRangeRequest(range(cwd));

      expect(binary).toEqual([]);
      expect(emitted).toMatchObject([
        { payload: { error: { code: "invalid_request" } } },
        { payload: { error: { code: "binary_unavailable" } } },
      ]);
    });
  });

  test("rejects an empty file-explorer cwd with an error envelope", async () => {
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd: "  ",
      path: ".",
      mode: "list",
      requestId: "req-empty",
    });

    expect(emitted).toEqual([
      {
        type: "file_explorer_response",
        payload: expect.objectContaining({
          error: "cwd is required",
          directory: null,
          file: null,
          requestId: "req-empty",
        }),
      },
    ]);
  });

  test("issues a download token for a real file", async () => {
    const cwd = makeDir("workspace-files-token-");
    writeFileSync(join(cwd, "report.txt"), "hello world");
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileDownloadTokenRequest({
      type: "file_download_token_request",
      cwd,
      path: "report.txt",
      requestId: "req-token",
    });

    expect(emitted).toHaveLength(1);
    const message = emitted[0];
    if (message.type !== "file_download_token_response") {
      throw new Error(`expected file_download_token_response, got ${message.type}`);
    }
    expect(message.payload.error).toBeNull();
    expect(typeof message.payload.token).toBe("string");
    expect(message.payload.fileName).toBe("report.txt");
    expect(message.payload.size).toBe(11);
  });

  test("rejects an empty download-token cwd with an error envelope", async () => {
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleFileDownloadTokenRequest({
      type: "file_download_token_request",
      cwd: "",
      path: "report.txt",
      requestId: "req-token-empty",
    });

    expect(emitted).toEqual([
      {
        type: "file_download_token_response",
        payload: expect.objectContaining({
          token: null,
          error: "cwd is required",
          requestId: "req-token-empty",
        }),
      },
    ]);
  });

  test("responds to a project icon request", async () => {
    const cwd = makeDir("workspace-files-icon-");
    const { subsystem, emitted } = makeSubsystem();

    await subsystem.handleProjectIconRequest({
      type: "project_icon_request",
      cwd,
      requestId: "req-icon",
    });

    expect(emitted).toHaveLength(1);
    const message = emitted[0];
    if (message.type !== "project_icon_response") {
      throw new Error(`expected project_icon_response, got ${message.type}`);
    }
    expect(message.payload.cwd).toBe(cwd);
    expect(message.payload.error).toBeNull();
  });

  test("round-trips an upload through transfer frames", async () => {
    const { subsystem, emitted, paseoHome } = makeSubsystem();

    const source = {};
    const ownership = new SessionDelivery((_source, message) => {
      emitted.push(message);
    });
    ownership.attach(source, true);
    const request = {
      type: "file.upload.request",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 11,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-upload",
    } as const;
    await ownership.request(source, request, async () =>
      subsystem.handleFileUploadRequest(request, ownership),
    );
    await subsystem.handleFileTransferFrame(
      uploadFrame({
        opcode: FileTransferOpcode.FileBegin,
        requestId: "req-upload",
        metadata: {
          mime: "text/plain",
          size: 11,
          encoding: "binary",
          modifiedAt: "2026-05-02T00:00:00.000Z",
          fileName: "notes.txt",
        },
      }),
      source,
    );
    await subsystem.handleFileTransferFrame(
      uploadFrame({
        opcode: FileTransferOpcode.FileChunk,
        requestId: "req-upload",
        payload: new TextEncoder().encode("hello world"),
      }),
      source,
    );
    await subsystem.handleFileTransferFrame(
      uploadFrame({ opcode: FileTransferOpcode.FileEnd, requestId: "req-upload" }),
      source,
    );

    const message = emitted.find((entry) => entry.type === "file.upload.response");
    if (message?.type !== "file.upload.response") {
      throw new Error("expected a file.upload.response message");
    }
    expect(message.payload.error).toBeNull();
    expect(message.payload.file?.fileName).toBe("notes.txt");
    const file = message.payload.file;
    if (!file) throw new Error("Expected uploaded file");
    expect(file.path.startsWith(join(paseoHome, "uploads"))).toBe(true);
    expect(readFileSync(file.path, "utf8")).toBe("hello world");
    await ownership.close();
  });

  describe.skipIf(isPlatform("win32"))("fs.path.inspect.request", () => {
    async function inspect(cwd: string, path: string) {
      const { subsystem, emitted } = makeSubsystem();
      await subsystem.handleFsPathInspectRequest({
        type: "fs.path.inspect.request",
        cwd,
        path,
        requestId: "req-inspect",
      });
      expect(emitted).toHaveLength(1);
      const message = emitted[0];
      if (message.type !== "fs.path.inspect.response") {
        throw new Error(`expected fs.path.inspect.response, got ${message.type}`);
      }
      return message.payload;
    }

    test("reports a regular file with its size", async () => {
      const cwd = makeDir("workspace-inspect-file-");
      writeFileSync(join(cwd, "notes.txt"), "hello");

      const payload = await inspect(cwd, "notes.txt");

      expect(payload).toMatchObject({
        exists: true,
        kind: "file",
        size: 5,
        error: null,
        requestId: "req-inspect",
      });
    });

    test("reports a directory", async () => {
      const cwd = makeDir("workspace-inspect-dir-");
      mkdirSync(join(cwd, "sub"));

      const payload = await inspect(cwd, "sub");

      expect(payload).toMatchObject({ exists: true, kind: "directory", error: null });
    });

    test("reports a symlink to a file as a symlink", async () => {
      const cwd = makeDir("workspace-inspect-link-");
      writeFileSync(join(cwd, "real.txt"), "hello");
      symlinkSync("real.txt", join(cwd, "link.txt"));

      const payload = await inspect(cwd, "link.txt");

      expect(payload).toMatchObject({ exists: true, kind: "symlink", error: null });
    });

    test("reports a symlink to a missing target as a symlink", async () => {
      const cwd = makeDir("workspace-inspect-dangling-");
      symlinkSync("missing.txt", join(cwd, "dangling.txt"));

      const payload = await inspect(cwd, "dangling.txt");

      expect(payload).toMatchObject({ exists: true, kind: "symlink", error: null });
    });

    test("reports a missing path as not existing", async () => {
      const cwd = makeDir("workspace-inspect-missing-");

      const missing = await inspect(cwd, "nope.txt");
      const belowMissingDir = await inspect(cwd, "nope/nested.txt");

      expect(missing).toMatchObject({ exists: false, kind: null, size: null, error: null });
      expect(belowMissingDir).toMatchObject({ exists: false, kind: null, error: null });
    });

    test("refuses a path outside the workspace", async () => {
      const cwd = makeDir("workspace-inspect-scope-");
      const outside = makeDir("workspace-inspect-outside-");
      writeFileSync(join(outside, "secret.txt"), "top secret");
      symlinkSync(outside, join(cwd, "outside-dir"));

      const lexical = await inspect(cwd, join("..", "other.txt"));
      const absolute = await inspect(cwd, join(outside, "secret.txt"));
      const throughLink = await inspect(cwd, "outside-dir/secret.txt");

      for (const payload of [lexical, absolute, throughLink]) {
        expect(payload.exists).toBe(false);
        expect(payload.kind).toBeNull();
        expect(payload.error).toBe("Access outside of workspace is not allowed");
      }
    });

    test("returns metadata only: no content and no link target", async () => {
      const cwd = makeDir("workspace-inspect-content-");
      writeFileSync(join(cwd, "secret.txt"), "TOP-SECRET-CONTENT");
      symlinkSync("secret.txt", join(cwd, "link-to-secret"));

      const file = await inspect(cwd, "secret.txt");
      const link = await inspect(cwd, "link-to-secret");

      for (const payload of [file, link]) {
        const wire = JSON.stringify(payload);
        expect(wire).not.toContain("TOP-SECRET-CONTENT");
        expect(Object.keys(payload).sort()).toEqual([
          "cwd",
          "error",
          "exists",
          "kind",
          "path",
          "requestId",
          "size",
        ]);
      }
      expect(JSON.stringify(link)).not.toContain("secret.txt");
    });

    test("requires a cwd", async () => {
      const payload = await inspect("  ", "notes.txt");

      expect(payload).toMatchObject({ exists: false, kind: null, error: "cwd is required" });
    });
  });
});

describe("WorkspaceFilesSession daemon state", () => {
  const DENIED = "Access to Paseo daemon state is not allowed";

  /**
   * A machine root holding the daemon home (with its secrets and a managed
   * worktree) next to an ordinary project. Clients choose `cwd`, so the root
   * stands in for `/` or the user's home.
   */
  function makeMachine() {
    const root = makeDir("workspace-files-machine-");
    const home = join(root, "paseo-home");
    const worktree = join(home, "worktrees", "proj", "feature");
    const project = join(root, "project");
    mkdirSync(worktree, { recursive: true });
    mkdirSync(join(home, "uploads", "upload-1"), { recursive: true });
    mkdirSync(join(home, "plans"));
    mkdirSync(join(home, "terminal-worker"));
    mkdirSync(project);
    writeFileSync(join(home, "local-credential"), "secret-credential");
    writeFileSync(join(home, "local-credential.abc.tmp"), "secret-tmp");
    writeFileSync(join(home, "daemon-keypair.json"), '{"secretKey":"k"}');
    writeFileSync(join(home, ".daemon-keypair.json.123.abc"), '{"secretKey":"k-tmp"}');
    writeFileSync(join(home, "hub-relationship.json"), '{"token":"hub-secret"}');
    writeFileSync(join(home, ".hub-relationship.json.123.abc"), '{"token":"hub-tmp"}');
    writeFileSync(join(home, "hub-relationship.invalid-1.json"), '{"token":"hub-quarantine"}');
    writeFileSync(join(home, "hub-credentials.json"), '{"token":"cli-secret"}');
    writeFileSync(join(home, ".hub-credentials.json.123.abc.tmp"), '{"token":"cli-tmp"}');
    writeFileSync(join(home, "hosts.json"), '{"hosts":[]}');
    writeFileSync(join(home, ".hosts-abc.tmp"), '{"hosts":[]}');
    writeFileSync(join(home, "terminal-worker", "worker.json"), '{"secret":"tw-secret"}');
    writeFileSync(join(home, "config.json"), "{}");
    writeFileSync(join(home, "daemon.log"), "daemon started\n");
    writeFileSync(join(worktree, "README.md"), "worktree file");
    writeFileSync(join(home, "uploads", "upload-1", "pasted.txt"), "uploaded");
    writeFileSync(join(home, "plans", "feature.md"), "# Plan");
    writeFileSync(join(project, "notes.txt"), "project file");
    symlinkSync(join(home, "local-credential"), join(project, "credential-link"));
    symlinkSync(join(home, "local-credential"), join(worktree, "credential-link"));
    symlinkSync(home, join(project, "home-link"));
    return { root, home, worktree, project };
  }

  async function readFile(
    subsystem: WorkspaceFilesSession,
    emitted: SessionOutboundMessage[],
    cwd: string,
    path: string,
  ) {
    emitted.length = 0;
    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path,
      mode: "file",
      requestId: "req-read",
    });
    const message = emitted[0];
    if (message?.type !== "file_explorer_response") throw new Error("expected a response");
    return message.payload;
  }

  test.each([
    ["the daemon home as cwd", (m: ReturnType<typeof makeMachine>) => [m.home, "local-credential"]],
    [
      "a path into the daemon home",
      (m: ReturnType<typeof makeMachine>) => [m.root, "paseo-home/daemon-keypair.json"],
    ],
    [
      "a `..` traversal",
      (m: ReturnType<typeof makeMachine>) => [m.root, "project/../paseo-home/local-credential"],
    ],
    [
      "a symlinked file",
      (m: ReturnType<typeof makeMachine>) => [m.root, "project/credential-link"],
    ],
    [
      "a symlinked directory",
      (m: ReturnType<typeof makeMachine>) => [m.root, "project/home-link/local-credential"],
    ],
    [
      "a symlink in a managed worktree",
      (m: ReturnType<typeof makeMachine>) => [
        m.root,
        "paseo-home/worktrees/proj/feature/credential-link",
      ],
    ],
  ])("refuses to read daemon secrets through %s", async (_name, target) => {
    const machine = makeMachine();
    const { subsystem, emitted } = makeSubsystem({ paseoHome: machine.home });
    const [cwd, path] = target(machine);

    const payload = await readFile(subsystem, emitted, cwd, path);

    expect(payload.file).toBeNull();
    expect(payload.error).toBe(DENIED);
  });

  test("refuses to stream daemon secrets as binary frames", async () => {
    const machine = makeMachine();
    const { subsystem, emitted, binary } = makeSubsystem({
      paseoHome: machine.home,
      hasBinaryChannel: true,
    });

    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd: machine.home,
      path: "local-credential",
      mode: "file",
      requestId: "req-stream",
      acceptBinary: true,
    });

    expect(binary).toEqual([]);
    expect(emitted).toMatchObject([
      { type: "file_explorer_response", payload: { file: null, error: DENIED } },
    ]);
  });

  test("refuses to read a range of daemon secrets", async () => {
    const machine = makeMachine();
    const { subsystem, emitted, binary } = makeSubsystem({
      paseoHome: machine.home,
      hasBinaryChannel: true,
    });

    await subsystem.handleFileReadRangeRequest({
      type: "fs.file.read_range.request",
      cwd: machine.root,
      path: "project/credential-link",
      offset: 0,
      length: 64,
      requestId: "req-range",
    });

    expect(binary).toEqual([]);
    expect(emitted).toMatchObject([
      {
        type: "fs.file.read_range.response",
        payload: { error: { code: "read_failed", message: DENIED } },
      },
    ]);
  });

  test("refuses to list the daemon home", async () => {
    const machine = makeMachine();
    const { subsystem, emitted } = makeSubsystem({ paseoHome: machine.home });

    for (const [cwd, path] of [
      [machine.home, "."],
      [machine.root, "paseo-home"],
      [machine.project, "home-link"],
    ]) {
      emitted.length = 0;
      await subsystem.handleFileExplorerRequest({
        type: "file_explorer_request",
        cwd,
        path,
        mode: "list",
        requestId: "req-list",
      });
      expect(emitted).toMatchObject([
        { type: "file_explorer_response", payload: { directory: null, error: DENIED } },
      ]);
    }
  });

  test("refuses a download token for daemon secrets", async () => {
    const machine = makeMachine();
    const { subsystem, emitted } = makeSubsystem({ paseoHome: machine.home });

    await subsystem.handleFileDownloadTokenRequest({
      type: "file_download_token_request",
      cwd: machine.root,
      path: "project/credential-link",
      requestId: "req-token",
    });

    expect(emitted).toMatchObject([
      { type: "file_download_token_response", payload: { token: null, error: DENIED } },
    ]);
  });

  test("refuses to watch daemon secrets", async () => {
    const machine = makeMachine();
    const { subsystem, emitted } = makeSubsystem({ paseoHome: machine.home });
    const source = {};
    const ownership = new SessionDelivery((_source, message) => {
      emitted.push(message);
    });
    ownership.attach(source, true);
    const request = {
      type: "fs.file.subscribe.request",
      cwd: machine.home,
      path: "daemon-keypair.json",
      requestId: "req-subscribe",
    } as const;

    await ownership.request(source, request, async () =>
      subsystem.handleFileSubscribeRequest(request, ownership),
    );

    expect(emitted).toMatchObject([
      {
        type: "fs.file.subscribe.response",
        payload: { initial: { status: "error", error: DENIED } },
      },
    ]);
    await ownership.close();
  });

  test("refuses to change daemon state", async () => {
    const machine = makeMachine();
    const { subsystem, emitted } = makeSubsystem({ paseoHome: machine.home });

    await subsystem.handleFileWriteRequest({
      type: "fs.file.write.request",
      cwd: machine.home,
      path: "config.json",
      content: '{"auth":null}',
      requestId: "req-write",
    });
    await subsystem.handleFileEntryCreateRequest({
      type: "fs.entry.create.request",
      cwd: machine.root,
      parentPath: "paseo-home",
      name: "planted.json",
      kind: "file",
      requestId: "req-create",
    });
    await subsystem.handleFileEntryRenameRequest({
      type: "fs.entry.rename.request",
      cwd: machine.home,
      path: "local-credential",
      name: "moved",
      requestId: "req-rename",
    });
    await subsystem.handleFileEntryDuplicateRequest({
      type: "fs.entry.duplicate.request",
      cwd: machine.home,
      path: "local-credential",
      requestId: "req-duplicate",
    });
    await subsystem.handleFileEntryDeleteRequest({
      type: "fs.entry.delete.request",
      cwd: machine.project,
      path: "home-link/daemon-keypair.json",
      requestId: "req-delete",
    });

    expect(emitted).toMatchObject([
      { type: "fs.file.write.response", payload: { result: { status: "error", error: DENIED } } },
      { type: "fs.entry.create.response", payload: { success: false, error: DENIED } },
      { type: "fs.entry.rename.response", payload: { success: false, error: DENIED } },
      { type: "fs.entry.duplicate.response", payload: { success: false, error: DENIED } },
      { type: "fs.entry.delete.response", payload: { success: false, error: DENIED } },
    ]);
    expect(readFileSync(join(machine.home, "config.json"), "utf8")).toBe("{}");
    expect(existsSync(join(machine.home, "planted.json"))).toBe(false);
    expect(existsSync(join(machine.home, "local-credential"))).toBe(true);
    expect(existsSync(join(machine.home, "daemon-keypair.json"))).toBe(true);
  });

  test("keeps files in managed worktrees, uploads, plans, and ordinary projects readable", async () => {
    const machine = makeMachine();
    const { subsystem, emitted } = makeSubsystem({ paseoHome: machine.home });

    for (const [cwd, path, content] of [
      [machine.worktree, "README.md", "worktree file"],
      [machine.root, "paseo-home/worktrees/proj/feature/README.md", "worktree file"],
      [join(machine.home, "uploads", "upload-1"), "pasted.txt", "uploaded"],
      [machine.root, "paseo-home/plans/feature.md", "# Plan"],
      [machine.project, "notes.txt", "project file"],
    ]) {
      const payload = await readFile(subsystem, emitted, cwd, path);
      expect(payload.error).toBeNull();
      expect(payload.file?.content).toBe(content);
    }

    emitted.length = 0;
    await subsystem.handleFileDownloadTokenRequest({
      type: "file_download_token_request",
      cwd: machine.worktree,
      path: "README.md",
      requestId: "req-token",
    });
    expect(emitted).toMatchObject([
      { type: "file_download_token_response", payload: { error: null, fileName: "README.md" } },
    ]);
  });

  test("keeps a configured worktrees root inside the daemon home readable", async () => {
    const machine = makeMachine();
    const custom = join(machine.home, "custom-worktrees", "proj");
    mkdirSync(custom, { recursive: true });
    writeFileSync(join(custom, "README.md"), "custom worktree file");
    const { subsystem, emitted } = makeSubsystem({
      paseoHome: machine.home,
      worktreesRoot: "custom-worktrees",
    });

    const payload = await readFile(subsystem, emitted, custom, "README.md");

    expect(payload.error).toBeNull();
    expect(payload.file?.content).toBe("custom worktree file");
  });

  test("lets owners read, list, and edit daemon settings and logs while blanket-banning secrets", async () => {
    const machine = makeMachine();
    let isOwner = true;
    const { subsystem, emitted } = makeSubsystem({
      paseoHome: machine.home,
      canAccessDaemonState: () => isOwner,
    });

    // Owner can read config.json and daemon.log
    const configPayload = await readFile(subsystem, emitted, machine.home, "config.json");
    expect(configPayload.error).toBeNull();
    expect(configPayload.file?.content).toBe("{}");

    const logPayload = await readFile(subsystem, emitted, machine.home, "daemon.log");
    expect(logPayload.error).toBeNull();
    expect(logPayload.file?.content).toBe("daemon started\n");

    // Owner can list $PASEO_HOME, and secret entries are filtered out
    emitted.length = 0;
    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd: machine.home,
      path: ".",
      mode: "list",
      requestId: "req-owner-list",
    });
    const listMessage = emitted[0];
    if (listMessage?.type !== "file_explorer_response") throw new Error("expected list response");
    expect(listMessage.payload.error).toBeNull();
    const names = (listMessage.payload.directory?.entries ?? []).map((entry) => entry.name);
    expect(names).toContain("config.json");
    expect(names).toContain("daemon.log");
    expect(names).not.toContain("local-credential");
    expect(names).not.toContain("local-credential.abc.tmp");
    expect(names).not.toContain("daemon-keypair.json");
    expect(names).not.toContain(".daemon-keypair.json.123.abc");
    expect(names).not.toContain("hub-relationship.json");
    expect(names).not.toContain(".hub-relationship.json.123.abc");
    expect(names).not.toContain("hub-relationship.invalid-1.json");
    expect(names).not.toContain("hub-credentials.json");
    expect(names).not.toContain(".hub-credentials.json.123.abc.tmp");
    expect(names).not.toContain("hosts.json");
    expect(names).not.toContain(".hosts-abc.tmp");
    expect(names).not.toContain("terminal-worker");

    // Owner still cannot read any blanket-banned secret directly or through symlinks
    for (const [cwd, secretPath] of [
      [machine.home, "local-credential"],
      [machine.home, "local-credential.abc.tmp"],
      [machine.home, "daemon-keypair.json"],
      [machine.home, ".daemon-keypair.json.123.abc"],
      [machine.home, "hub-relationship.json"],
      [machine.home, ".hub-relationship.json.123.abc"],
      [machine.home, "hub-relationship.invalid-1.json"],
      [machine.home, "hub-credentials.json"],
      [machine.home, ".hub-credentials.json.123.abc.tmp"],
      [machine.home, "hosts.json"],
      [machine.home, ".hosts-abc.tmp"],
      [machine.home, "terminal-worker/worker.json"],
      [machine.root, "project/credential-link"],
    ]) {
      const payload = await readFile(subsystem, emitted, cwd, secretPath);
      expect(payload.file).toBeNull();
      expect(payload.error).toBe(DENIED);
    }

    // Owner cannot create or rename onto a secret path
    emitted.length = 0;
    await subsystem.handleFileEntryCreateRequest({
      type: "fs.entry.create.request",
      cwd: machine.home,
      parentPath: ".",
      name: "local-credential",
      kind: "file",
      requestId: "req-create-secret",
    });
    await subsystem.handleFileEntryRenameRequest({
      type: "fs.entry.rename.request",
      cwd: machine.home,
      path: "daemon.log",
      name: "hosts.json",
      requestId: "req-rename-secret",
    });
    expect(emitted).toMatchObject([
      { type: "fs.entry.create.response", payload: { success: false, error: DENIED } },
      { type: "fs.entry.rename.response", payload: { success: false, error: DENIED } },
    ]);

    // Revoking owner authority immediately blocks config.json and daemon.log
    isOwner = false;
    const revokedConfig = await readFile(subsystem, emitted, machine.home, "config.json");
    expect(revokedConfig.file).toBeNull();
    expect(revokedConfig.error).toBe(DENIED);
  });
});
