// Ported from t3code (MIT), apps/web/src/components/files/binaryPreview.worker.test.ts @ 5769aab5. See ../LICENSE.t3code
import { describe, expect, it } from "vitest";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import type { ArchiveWorkerRequest, ArchiveWorkerResult } from "./archive-protocol";
import { ARCHIVE_ENTRY_MAX_BYTES } from "../zip/bounded-zip";
import { gzipBytes, tarBytes } from "./testing";

const encode = (value: string) => new TextEncoder().encode(value);

function listedEntry(member: { path: string; bytes: Uint8Array }) {
  return {
    path: member.path,
    size: member.bytes.length,
    directory: false,
    modified: "1970-01-01T00:00:00.000Z",
  };
}

async function withWorker<T>(
  run: (request: (input: ArchiveWorkerRequest) => Promise<ArchiveWorkerResult>) => Promise<T>,
): Promise<T> {
  const engines = await ensurePreviewEngines();
  const worker = new Worker(engines.urls.archiveWorker, { type: "module" });
  const request = (input: ArchiveWorkerRequest) =>
    new Promise<ArchiveWorkerResult>((resolve, reject) => {
      worker.addEventListener(
        "message",
        (event: MessageEvent<ArchiveWorkerResult>) => resolve(event.data),
        { once: true },
      );
      worker.addEventListener("error", () => reject(new Error("worker failed")), { once: true });
      worker.postMessage(input, []);
    });
  try {
    return await run(request);
  } finally {
    worker.terminate();
  }
}

describe("the archive worker", () => {
  it("only copies previewable TAR payloads with a 10485761-byte entry", async () => {
    const large = new Uint8Array(ARCHIVE_ENTRY_MAX_BYTES + 1).fill(97);
    const members = [
      { path: "before.txt", bytes: encode("before") },
      { path: "large.txt", bytes: large },
      { path: "empty.txt", bytes: new Uint8Array() },
      { path: "after.txt", bytes: encode("after") },
    ];
    const bytes = tarBytes(members);
    await withWorker(async (request) => {
      expect(
        await request({ type: "open", name: "mixed.tar", bytes: bytes.buffer.slice(0) }),
      ).toEqual({
        type: "archive",
        entries: members.map(listedEntry),
      });
      for (const member of members) {
        const result = await request({ type: "entry", path: member.path });
        if (member.bytes.length > ARCHIVE_ENTRY_MAX_BYTES) {
          expect(result).toEqual({
            type: "error",
            code: "archiveEntryTooLarge",
            message: "archiveEntryTooLarge",
            sizeBytes: undefined,
          });
        } else {
          if (result.type !== "entry") throw new Error("Expected entry");
          expect(result.path).toBe(member.path);
          expect(Array.from(result.bytes)).toEqual(Array.from(member.bytes));
        }
      }
      expect(await request({ type: "entry", path: "missing.txt" })).toMatchObject({
        type: "error",
        code: "archiveEntryUnavailable",
      });
    });
  });

  it.each([
    { name: "backup.gz", tar: true },
    { name: "notes.gz", tar: false },
  ])("opens $name as a TAR only when its first header holds: $tar", async ({ name, tar }) => {
    const payload = tar
      ? tarBytes([{ path: "notes.txt", bytes: encode("hi\n") }])
      : new Uint8Array(2048).fill(97);
    const gzipped = await gzipBytes(payload);
    await withWorker(async (request) => {
      expect(await request({ type: "open", name, bytes: gzipped.buffer.slice(0) })).toMatchObject({
        type: "archive",
        entries: [tar ? { path: "notes.txt", size: 3 } : { path: "notes", size: 2048 }],
      });
    });
  });

  it("lists concatenated gzip members as one entry", async () => {
    const first = await gzipBytes(encode("abc"));
    const second = await gzipBytes(encode("def"));
    const joined = new Uint8Array(first.length + second.length);
    joined.set(first, 0);
    joined.set(second, first.length);
    await withWorker(async (request) => {
      expect(await request({ type: "open", name: "two.gz", bytes: joined.buffer })).toMatchObject({
        type: "archive",
        entries: [{ path: "two", size: 6 }],
      });
      const entry = await request({ type: "entry", path: "two" });
      if (entry.type !== "entry") throw new Error("Expected entry");
      expect(new TextDecoder().decode(entry.bytes)).toBe("abcdef");
    });
  });

  it("reports a coded failure for bytes that are not an archive", async () => {
    await withWorker(async (request) => {
      expect(
        await request({
          type: "open",
          name: "broken.zip",
          bytes: new Uint8Array(64).fill(7).buffer,
        }),
      ).toMatchObject({ type: "error", code: "zipUnreadable" });
    });
  });
});
