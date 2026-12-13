// Ported from t3code (MIT), apps/web/src/components/files/binaryPreview.worker.test.ts @ 5769aab5. See ../LICENSE.t3code
import { describe, expect, it } from "vitest";
import { PreviewError } from "../preview-failure";
import { ARCHIVE_ENTRY_MAX_BYTES, ARCHIVE_MAX_ENTRIES } from "../zip/bounded-zip";
import type { ArchiveFiles } from "./archive-protocol";
import { readArchiveEntry } from "./open-archive";
import { startsWithTarHeader, tarEntries } from "./tar";
import { paxRecord, tarBytes } from "./testing";

const encode = (value: string) => new TextEncoder().encode(value);

function failureCode(action: () => unknown): string | undefined {
  try {
    action();
  } catch (cause) {
    return cause instanceof PreviewError ? cause.code : undefined;
  }
  return undefined;
}

describe("tarEntries", () => {
  it("only copies previewable TAR payloads with a 10485761-byte entry", () => {
    const large = new Uint8Array(ARCHIVE_ENTRY_MAX_BYTES + 1).fill(97);
    const before = encode("before");
    const after = encode("after");
    const bytes = tarBytes([
      { path: "before.txt", bytes: before },
      { path: "large.txt", bytes: large },
      { path: "empty.txt" },
      { path: "large-link.txt", type: "1", link: "large.txt" },
      { path: "after.txt", bytes: after },
    ]);
    const files: ArchiveFiles = new Map();
    const modified = "1970-01-01T00:00:00.000Z";

    expect(tarEntries(bytes, files)).toEqual([
      { path: "before.txt", size: 6, directory: false, modified },
      { path: "large.txt", size: large.length, directory: false, modified },
      { path: "empty.txt", size: 0, directory: false, modified },
      { path: "large-link.txt", size: large.length, directory: false, modified },
      { path: "after.txt", size: 5, directory: false, modified },
    ]);

    // An entry over the cap is kept as its size, so its payload was never copied.
    expect(files.get("large.txt")).toBe(ARCHIVE_ENTRY_MAX_BYTES + 1);
    expect(files.get("large-link.txt")).toBe(ARCHIVE_ENTRY_MAX_BYTES + 1);
    for (const [path, expected] of [
      ["before.txt", before],
      ["empty.txt", new Uint8Array()],
      ["after.txt", after],
    ] as const) {
      const copy = files.get(path);
      if (typeof copy === "number" || copy === undefined) throw new Error(`${path} has no bytes`);
      expect(copy.buffer).not.toBe(bytes.buffer);
      expect(Array.from(copy)).toEqual(Array.from(expected));
    }

    expect(failureCode(() => readArchiveEntry(files, "large.txt"))).toBe("archiveEntryTooLarge");
    expect(failureCode(() => readArchiveEntry(files, "large-link.txt"))).toBe(
      "archiveEntryTooLarge",
    );
    expect(Array.from(readArchiveEntry(files, "before.txt"))).toEqual(Array.from(before));
    expect(readArchiveEntry(files, "empty.txt").length).toBe(0);
    expect(failureCode(() => readArchiveEntry(files, "missing.txt"))).toBe(
      "archiveEntryUnavailable",
    );
  });

  it("reads GNU long names, PAX paths and times, and folders", () => {
    const longName = `${"d/".repeat(80)}file.txt`;
    const bytes = tarBytes([
      { path: "././@LongLink", type: "L", bytes: encode(`${longName}\0`) },
      { path: "short", bytes: encode("long") },
      {
        path: "pax-header",
        type: "x",
        bytes: encode(paxRecord("path", "pax/name.txt") + paxRecord("mtime", "86400")),
      },
      { path: "ignored", bytes: encode("pax") },
      { path: "folder/", type: "5" },
    ]);
    const files: ArchiveFiles = new Map();
    expect(tarEntries(bytes, files)).toEqual([
      { path: longName, size: 4, directory: false, modified: "1970-01-01T00:00:00.000Z" },
      { path: "pax/name.txt", size: 3, directory: false, modified: "1970-01-02T00:00:00.000Z" },
      { path: "folder/", size: 0, directory: true, modified: "1970-01-01T00:00:00.000Z" },
    ]);
  });

  it("skips a GNU sparse PAX member instead of listing its packed data", () => {
    const files: ArchiveFiles = new Map();
    const entries = tarEntries(
      tarBytes([
        {
          path: "pax-header",
          type: "x",
          bytes: encode(paxRecord("GNU.sparse.major", "1") + paxRecord("GNU.sparse.name", "big")),
        },
        { path: "./GNUSparseFile.0/big", bytes: encode("1\n0\n4\ndata") },
        { path: "plain.txt", bytes: encode("plain") },
      ]),
      files,
    );
    expect(entries.map((entry) => entry.path)).toEqual(["plain.txt"]);
    expect(files.has("./GNUSparseFile.0/big")).toBe(false);
  });

  it("drops an earlier file that a sparse member replaces under its GNU.sparse.name", () => {
    const files: ArchiveFiles = new Map();
    const entries = tarEntries(
      tarBytes([
        { path: "big", bytes: encode("stale") },
        {
          path: "pax-header",
          type: "x",
          bytes: encode(paxRecord("GNU.sparse.major", "1") + paxRecord("GNU.sparse.name", "big")),
        },
        { path: "./GNUSparseFile.0/big", bytes: encode("1\n0\n4\ndata") },
        { path: "plain.txt", bytes: encode("plain") },
      ]),
      files,
    );
    expect(entries.map((entry) => entry.path)).toEqual(["plain.txt"]);
    expect(files.has("big")).toBe(false);
  });

  it("keeps the raw names of parent and absolute entries", () => {
    const files: ArchiveFiles = new Map();
    const entries = tarEntries(
      tarBytes([
        { path: "../escape.txt", bytes: encode("escape body") },
        { path: "/abs/root.txt", bytes: encode("root body") },
      ]),
      files,
    );
    expect(entries.map((entry) => entry.path)).toEqual(["../escape.txt", "/abs/root.txt"]);
    expect(files.has("../escape.txt")).toBe(true);
    expect(files.has("/abs/root.txt")).toBe(true);
  });

  it("refuses more entries than the entry limit", () => {
    const members = Array.from({ length: ARCHIVE_MAX_ENTRIES + 1 }, (_, index) => ({
      path: `f${index}`,
    }));
    expect(failureCode(() => tarEntries(tarBytes(members), new Map()))).toBe(
      "archiveTooManyEntries",
    );
    const atLimit = members.slice(0, ARCHIVE_MAX_ENTRIES);
    expect(tarEntries(tarBytes(atLimit), new Map())).toHaveLength(ARCHIVE_MAX_ENTRIES);
  });

  it("refuses a path longer than 1,024 characters", () => {
    const bytes = tarBytes([
      { path: "././@LongLink", type: "L", bytes: encode(`${"a".repeat(1025)}\0`) },
      { path: "short", bytes: encode("x") },
    ]);
    expect(failureCode(() => tarEntries(bytes, new Map()))).toBe("archiveEntryDamaged");
  });

  it("refuses a PAX block over 64 KiB", () => {
    const bytes = tarBytes([{ path: "pax-header", type: "x", bytes: new Uint8Array(65537) }]);
    expect(failureCode(() => tarEntries(bytes, new Map()))).toBe("archiveMetadataTooLarge");
  });

  it.each(["L", "K"])("refuses a GNU long name or link block (%s) over 64 KiB", (type) => {
    const bytes = tarBytes([
      { path: "././@LongLink", type, bytes: new Uint8Array(65537).fill(97) },
      { path: "short", bytes: encode("x") },
    ]);
    expect(failureCode(() => tarEntries(bytes, new Map()))).toBe("archiveMetadataTooLarge");
  });

  it("refuses a TAR cut inside a later header", () => {
    const whole = tarBytes([
      { path: "a.txt", bytes: encode("first") },
      { path: "b.txt", bytes: encode("second") },
    ]);
    // Header and content of the first member take two blocks; keep 100 bytes of the next header.
    const cut = whole.slice(0, 1024 + 100);
    expect(failureCode(() => tarEntries(cut, new Map()))).toBe("tarHeaderDamaged");
  });

  it("accepts a TAR whose end blocks are missing at a block boundary", () => {
    const whole = tarBytes([{ path: "a.txt", bytes: encode("first") }]);
    expect(tarEntries(whole.slice(0, 1024), new Map()).map((entry) => entry.path)).toEqual([
      "a.txt",
    ]);
  });

  it("refuses an entry whose size runs past the end of the archive", () => {
    const bytes = tarBytes([{ path: "big.txt", bytes: encode("x"), declaredSize: 1 << 20 }]);
    expect(failureCode(() => tarEntries(bytes, new Map()))).toBe("archiveEntryDamaged");
  });

  it("refuses damaged PAX records", () => {
    const bytes = tarBytes([{ path: "pax-header", type: "x", bytes: encode("zz bad record\n") }]);
    expect(failureCode(() => tarEntries(bytes, new Map()))).toBe("tarMetadataDamaged");
  });

  it("refuses a header whose checksum does not hold", () => {
    const bytes = tarBytes([{ path: "a.txt", bytes: encode("a") }]);
    bytes[0] = 98;
    expect(failureCode(() => tarEntries(bytes, new Map()))).toBe("tarHeaderDamaged");
  });

  it("refuses a checksum field that is not octal", () => {
    const bytes = tarBytes([{ path: "a.txt", bytes: encode("a") }]);
    bytes.set(encode("zzzzzz\0 "), 148);
    expect(failureCode(() => tarEntries(bytes, new Map()))).toBe("tarNumericFormat");
  });

  it("refuses an archive with no entries", () => {
    expect(failureCode(() => tarEntries(new Uint8Array(1024), new Map()))).toBe("archiveEmpty");
  });
});

describe("startsWithTarHeader", () => {
  it("holds for a TAR and not for plain bytes", () => {
    expect(startsWithTarHeader(tarBytes([{ path: "a.txt", bytes: encode("a") }]))).toBe(true);
    expect(startsWithTarHeader(new Uint8Array(2048).fill(97))).toBe(false);
  });
});
