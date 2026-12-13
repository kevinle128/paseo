// Ported from t3code (MIT), apps/web/src/components/files/diskImage.test.ts @ 5769aab5. See ../LICENSE.t3code
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { PreviewError } from "../preview-failure";
import { bytesSource, listDiskImage, type DiskImageLimits } from "./disk-image";
import {
  CHUNK_RAW,
  CHUNK_ZERO,
  CHUNK_ZLIB,
  hfsVolume,
  rawImage,
  setLeafOffset,
  udifBytes,
  volumeRecords,
  zlibBytes,
  type ChunkSpec,
} from "./disk-image-testing";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

// `hdiutil create -fs HFS+ -format UDZO`: Demo.app, an Applications symlink and a dot folder.
async function fixture(name: string): Promise<Uint8Array<ArrayBuffer>> {
  const file = await readFile(
    new URL(`../../../../e2e/fixtures/disk-images/${name}`, import.meta.url),
  );
  return new Uint8Array(file);
}

async function failureCode(
  bytes: Uint8Array<ArrayBuffer>,
  limits?: Partial<DiskImageLimits>,
): Promise<string | undefined> {
  try {
    await listDiskImage(bytesSource(bytes), limits);
  } catch (cause) {
    return cause instanceof PreviewError ? cause.code : `not a preview error: ${String(cause)}`;
  }
  return undefined;
}

const DEMO_ROWS = [
  { path: ".background", directory: true, link: undefined },
  { path: ".background/readme.txt", directory: false, link: undefined },
  { path: "Applications", directory: false, link: "/Applications" },
  { path: "Demo.app", directory: true, link: undefined },
  { path: "Demo.app/Contents", directory: true, link: undefined },
  { path: "Demo.app/Contents/Info.plist", directory: false, link: undefined },
  { path: "Demo.app/Contents/MacOS", directory: true, link: undefined },
  { path: "Demo.app/Contents/MacOS/Demo", directory: false, link: undefined },
];

const rows = (entries: readonly { path: string; directory: boolean; link?: string }[]) =>
  entries
    .map(({ path, directory, link }) => ({ path, directory, link }))
    .toSorted((a, b) => a.path.localeCompare(b.path));

describe("listDiskImage", () => {
  it("lists an HFS+ volume from a zlib UDIF image and reads its files", async () => {
    const listing = await listDiskImage(bytesSource(await fixture("demo.dmg")));

    expect(listing.volume).toBe("Demo 1.0");
    expect(rows(listing.entries)).toEqual(DEMO_ROWS);
    expect(decode(await listing.readFile("Demo.app/Contents/MacOS/Demo", 1024))).toBe(
      "#!/bin/sh\necho demo\n",
    );
  });

  it("lists the volume after an empty HFS+ volume", async () => {
    const listing = await listDiskImage(bytesSource(await fixture("empty-first-volume.dmg")));
    expect(listing.volume).toBe("Demo 1.0");
    expect(rows(listing.entries)).toEqual(DEMO_ROWS);
  });

  it("lists the volume after an unreadable catalog", async () => {
    const listing = await listDiskImage(bytesSource(await fixture("unreadable-first-catalog.dmg")));
    expect(listing.volume).toBe("Demo 1.0");
    expect(rows(listing.entries)).toEqual(DEMO_ROWS);
  });

  it("reports an unreadable catalog over an empty volume", async () => {
    expect(await failureCode(await fixture("empty-volume-then-unreadable-catalog.dmg"))).toBe(
      "diskImageDamaged",
    );
  });

  it("refuses an encrypted image, an image without a trailer and a file under one sector", async () => {
    const encrypted = new Uint8Array(1032);
    encrypted.set(encode("encrcdsa"));
    expect(await failureCode(encrypted)).toBe("diskImageEncrypted");
    expect(await failureCode(new Uint8Array(1024))).toBe("diskImageUnsupported");
    expect(await failureCode(new Uint8Array(100))).toBe("diskImageDamaged");
  });

  it("limits entry reads", async () => {
    const listing = await listDiskImage(bytesSource(await fixture("demo.dmg")));
    await expect(listing.readFile("Demo.app/Contents/MacOS/Demo", 1)).rejects.toMatchObject({
      code: "archiveEntryTooLarge",
    });
    await expect(listing.readFile("missing", 1024)).rejects.toMatchObject({
      code: "archiveEntryUnavailable",
    });
  });

  it("lists a built volume and reads its file", async () => {
    const image = rawImage(
      hfsVolume(
        volumeRecords(
          { parentId: 2, name: "docs", folderId: 20 },
          { parentId: 20, name: "a.txt", fileId: 30, content: encode("hello") },
        ),
      ),
    );
    const listing = await listDiskImage(bytesSource(image));
    expect(listing.volume).toBe("Vol");
    expect(rows(listing.entries).map((row) => row.path)).toEqual(["docs", "docs/a.txt"]);
    expect(decode(await listing.readFile("docs/a.txt", 1024))).toBe("hello");
  });
});

describe("listDiskImage bounds on compressed data", () => {
  const data = new Uint8Array(8192);
  const image = (...chunks: ChunkSpec[]) =>
    udifBytes({ data, partitions: [{ name: "disk image (Apple_HFS : 1)", chunks }] });
  const stored = (startSector: number, offset: number, length: number): ChunkSpec => ({
    type: CHUNK_RAW,
    startSector,
    sectors: 8,
    offset,
    length,
  });

  it("refuses two chunks that share compressed bytes", async () => {
    expect(await failureCode(image(stored(0, 0, 4096), stored(8, 0, 4096)))).toBe(
      "diskImageDamaged",
    );
    expect(await failureCode(image(stored(0, 0, 4096), stored(8, 2048, 4096)))).toBe(
      "diskImageDamaged",
    );
  });

  it("refuses a compressed range that leaves the file", async () => {
    expect(await failureCode(image(stored(0, 1_000_000_000, 4096)))).toBe("diskImageDamaged");
  });

  it("refuses a stored chunk whose range is not its length, and an empty range", async () => {
    expect(await failureCode(image(stored(0, 0, 100)))).toBe("diskImageDamaged");
    expect(await failureCode(image({ ...stored(0, 0, 0), type: CHUNK_ZLIB }))).toBe(
      "diskImageDamaged",
    );
  });

  it("refuses a zlib range far longer than the chunk it fills", async () => {
    expect(
      await failureCode(
        image({ type: CHUNK_ZLIB, startSector: 0, sectors: 1, offset: 0, length: 5000 }),
      ),
    ).toBe("diskImageDamaged");
  });

  it("stops a zlib chunk that inflates past its declared length", async () => {
    const bomb = await zlibBytes(new Uint8Array(1024 * 1024));
    const bytes = udifBytes({
      data: bomb,
      partitions: [
        {
          name: "disk image (Apple_HFS : 1)",
          chunks: [
            { type: CHUNK_ZLIB, startSector: 0, sectors: 4, offset: 0, length: bomb.length },
          ],
        },
      ],
    });
    expect(await failureCode(bytes)).toBe("diskImageDamaged");
  });

  it("refuses a zlib chunk that inflates to less than its declared length", async () => {
    const short = await zlibBytes(new Uint8Array(512));
    const bytes = udifBytes({
      data: short,
      partitions: [
        {
          name: "disk image (Apple_HFS : 1)",
          chunks: [
            { type: CHUNK_ZLIB, startSector: 0, sectors: 4, offset: 0, length: short.length },
          ],
        },
      ],
    });
    expect(await failureCode(bytes)).toBe("diskImageDamaged");
  });

  it("stops a listing that needs more chunk data than its work limit", async () => {
    const demo = await fixture("demo.dmg");
    expect(await failureCode(demo, { workBytes: 1 })).toBe("diskImageTooMuchWork");
    expect(await failureCode(demo)).toBeUndefined();
  });

  it("gives each file read its own work limit", async () => {
    // The volume is one raw chunk that the listing caches, so a read costs twice the file's
    // size. The limit fits the listing or one read, but not the listing and two reads together.
    const content = new Uint8Array(64 * 1024).fill(120);
    const volume = rawImage(
      hfsVolume(volumeRecords({ parentId: 2, name: "big.bin", fileId: 30, content })),
    );
    const listing = await listDiskImage(bytesSource(volume), {
      workBytes: 2 * content.length + 16 * 1024,
    });
    for (let count = 0; count < 2; count++)
      expect((await listing.readFile("big.bin", 1024 * 1024)).length).toBe(content.length);
  });
});

describe("listDiskImage bounds on the catalog", () => {
  const file = (name: string) => ({ parentId: 2, name, fileId: 30, content: encode("x") });
  const catalogFailure = (
    records: ReturnType<typeof volumeRecords>,
    edit?: Parameters<typeof hfsVolume>[1],
  ) => failureCode(rawImage(hfsVolume(records, edit)));

  it("refuses record offsets that repeat or fall", async () => {
    const records = volumeRecords(file("a.txt"), file("b.txt"));
    expect(
      await catalogFailure(records, {
        editLeaf: (leaf, offsets) => setLeafOffset(leaf, 1, offsets[0]!),
      }),
    ).toBe("diskImageDamaged");
    expect(
      await catalogFailure(records, {
        editLeaf: (leaf, offsets) => setLeafOffset(leaf, 2, offsets[0]!),
      }),
    ).toBe("diskImageDamaged");
  });

  it("refuses a free-space offset inside the offset table", async () => {
    const records = volumeRecords(file("a.txt"));
    expect(
      await catalogFailure(records, { editLeaf: (leaf) => setLeafOffset(leaf, 2, 4096 - 2) }),
    ).toBe("diskImageDamaged");
  });

  it("refuses a record whose data runs past its own span", async () => {
    const records = volumeRecords(file("a.txt"));
    expect(
      await catalogFailure(records, {
        editLeaf: (leaf, offsets) => setLeafOffset(leaf, 1, offsets[0]! + 20),
      }),
    ).toBe("diskImageDamaged");
  });

  it("refuses a name over 255 units", async () => {
    expect(await catalogFailure(volumeRecords(file("a".repeat(256))))).toBe("diskImageDamaged");
    expect(await catalogFailure(volumeRecords(file("a".repeat(255))))).toBeUndefined();
  });

  it("refuses more name units or path characters than its limits", async () => {
    const records = volumeRecords(file("a.txt"), file("b.txt"));
    const image = rawImage(hfsVolume(records));
    expect(await failureCode(image, { nameUnits: 5 })).toBe("diskImageTooMuchWork");
    expect(await failureCode(image, { pathUnits: 5 })).toBe("diskImageTooMuchWork");
    expect(await failureCode(image)).toBeUndefined();
  });

  it("leaves out folders that are their own ancestors", async () => {
    const image = rawImage(
      hfsVolume(
        volumeRecords(
          { parentId: 21, name: "a", folderId: 20 },
          { parentId: 20, name: "b", folderId: 21 },
          { parentId: 20, name: "inside.txt", fileId: 31, content: encode("x") },
          { parentId: 2, name: "ok.txt", fileId: 32, content: encode("ok") },
        ),
      ),
    );
    const listing = await listDiskImage(bytesSource(image));
    expect(listing.entries.map((entry) => entry.path)).toEqual(["ok.txt"]);
    expect(decode(await listing.readFile("ok.txt", 1024))).toBe("ok");
  });
});

describe("listDiskImage bounds on data that the catalog names", () => {
  it("stops a zlib chunk of the largest allowed input that inflates far past its length", async () => {
    // 2,048 bytes declared; the range may be 3,328 bytes, and about 3 MiB of zeros fits in that.
    const bomb = await zlibBytes(new Uint8Array(3 * 1024 * 1024));
    expect(bomb.length).toBeLessThanOrEqual(3328);
    const bytes = udifBytes({
      data: bomb,
      partitions: [
        {
          name: "disk image (Apple_HFS : 1)",
          chunks: [
            { type: CHUNK_ZLIB, startSector: 0, sectors: 4, offset: 0, length: bomb.length },
          ],
        },
      ],
    });
    expect(await failureCode(bytes)).toBe("diskImageDamaged");
  });

  it("charges a zero-filled catalog to the work limit and stops the whole listing", async () => {
    // The first volume names a 32 MiB catalog in a zero run. The second volume is valid.
    const sparse = hfsVolume(volumeRecords()).slice(0, 4 * 4096);
    const view = new DataView(sparse.buffer);
    view.setBigUint64(1024 + 272, BigInt(32 * 1024 * 1024));
    view.setUint32(1024 + 272 + 12, 8192);
    view.setUint32(1024 + 272 + 16, 4);
    view.setUint32(1024 + 272 + 20, 8192);
    const valid = hfsVolume(
      volumeRecords({ parentId: 2, name: "a.txt", fileId: 30, content: encode("a") }),
    );
    const data = new Uint8Array(sparse.length + valid.length);
    data.set(sparse, 0);
    data.set(valid, sparse.length);
    const bytes = udifBytes({
      data,
      partitions: [
        {
          name: "first (Apple_HFS : 1)",
          chunks: [
            {
              type: CHUNK_RAW,
              startSector: 0,
              sectors: sparse.length / 512,
              offset: 0,
              length: sparse.length,
            },
            {
              type: CHUNK_ZERO,
              startSector: sparse.length / 512,
              sectors: 65536,
              offset: 0,
              length: 0,
            },
          ],
        },
        {
          name: "second (Apple_HFS : 2)",
          chunks: [
            {
              type: CHUNK_RAW,
              startSector: 0,
              sectors: valid.length / 512,
              offset: sparse.length,
              length: valid.length,
            },
          ],
        },
      ],
    });
    expect(await failureCode(bytes, { workBytes: 4 * 1024 * 1024 })).toBe("diskImageTooMuchWork");
    // With room to spare the first volume is merely unreadable and the second one lists.
    const listing = await listDiskImage(bytesSource(bytes));
    expect(listing.entries.map((entry) => entry.path)).toEqual(["a.txt"]);
  });

  it("shows a slash inside a name as a colon instead of a folder", async () => {
    const image = rawImage(
      hfsVolume(
        volumeRecords({
          parentId: 2,
          name: "Meeting 12/13.txt",
          fileId: 30,
          content: encode("notes"),
        }),
      ),
    );
    const listing = await listDiskImage(bytesSource(image));
    expect(rows(listing.entries)).toEqual([
      { path: "Meeting 12:13.txt", directory: false, link: undefined },
    ]);
    expect(decode(await listing.readFile("Meeting 12:13.txt", 1024))).toBe("notes");
  });

  it("numbers repeated names in order", async () => {
    const image = rawImage(
      hfsVolume(
        volumeRecords(
          ...["a", "b", "c", "d"].map((content, index) => ({
            parentId: 2,
            name: "same.txt",
            fileId: 30 + index,
            content: encode(content),
          })),
        ),
      ),
    );
    const listing = await listDiskImage(bytesSource(image));
    const paths = listing.entries.map((entry) => entry.path);
    expect(paths).toEqual(["same.txt", "same.txt (2)", "same.txt (3)", "same.txt (4)"]);
    const texts = await Promise.all(
      paths.map(async (path) => decode(await listing.readFile(path, 1024))),
    );
    expect(texts).toEqual(["a", "b", "c", "d"]);
  });

  it("keeps the listing when a top-level symlink target cannot be read", async () => {
    const slnk = { type: "slnk", creator: "rhap" };
    const image = rawImage(
      hfsVolume(
        volumeRecords(
          { parentId: 2, name: "a.txt", fileId: 30, content: encode("hello") },
          // The fork names no blocks for its bytes, so reading it fails as damaged.
          {
            parentId: 2,
            name: "Applications",
            fileId: 31,
            content: encode("/Applications"),
            inlineBlocks: 0,
            finderInfo: slnk,
          },
        ),
      ),
    );
    const listing = await listDiskImage(bytesSource(image));
    expect(rows(listing.entries)).toEqual([
      { path: "a.txt", directory: false, link: undefined },
      { path: "Applications", directory: false, link: undefined },
    ]);
    expect(decode(await listing.readFile("a.txt", 1024))).toBe("hello");
  });

  it("keeps two names that normalize to one path apart", async () => {
    const composed = "\u00c5";
    const decomposed = "A\u030a";
    const image = rawImage(
      hfsVolume(
        volumeRecords(
          { parentId: 2, name: composed, fileId: 30, content: encode("composed") },
          { parentId: 2, name: decomposed, fileId: 31, content: encode("decomposed") },
        ),
      ),
    );
    const listing = await listDiskImage(bytesSource(image));
    const paths = listing.entries.map((entry) => entry.path);
    expect(new Set(paths).size).toBe(2);
    const texts = await Promise.all(
      paths.map(async (path) => decode(await listing.readFile(path, 1024))),
    );
    expect(texts.toSorted()).toEqual(["composed", "decomposed"]);
  });

  describe("with an extents overflow file", () => {
    // Three blocks of content, each starting with its own letter. The file names the first block
    // itself; the overflow records name the second block and the third.
    const content = new Uint8Array(3 * 4096);
    content.fill(97, 0, 4096);
    content.fill(98, 4096, 8192);
    content.fill(99, 8192);
    const file = { parentId: 2, name: "big.bin", fileId: 30, content, inlineBlocks: 1 };
    const second = { fileId: 30, startBlock: 1, extents: [{ start: 6, count: 1 }] };
    const third = { fileId: 30, startBlock: 2, extents: [{ start: 7, count: 1 }] };
    const read = async (overflow: Parameters<typeof hfsVolume>[1] extends infer O ? O : never) => {
      const listing = await listDiskImage(
        bytesSource(rawImage(hfsVolume(volumeRecords(file), overflow))),
      );
      return listing.readFile("big.bin", 1024 * 1024);
    };

    it("reads a file whose later blocks are in overflow records", async () => {
      expect(Array.from(await read({ overflow: [third, second] }))).toEqual(Array.from(content));
    });

    it("refuses a file when a record in the middle is missing", async () => {
      await expect(read({ overflow: [third] })).rejects.toMatchObject({ code: "diskImageDamaged" });
    });

    it("refuses a record that starts past the blocks so far", async () => {
      await expect(read({ overflow: [{ ...second, startBlock: 5 }, third] })).rejects.toMatchObject(
        { code: "diskImageDamaged" },
      );
    });

    it("reads only the overflow records the requested bytes need", async () => {
      // The catalog claims 100 blocks, but the five bytes sit in the first one. The misplaced
      // overflow record past them is never consulted, so the symlink and the file still read.
      const image = rawImage(
        hfsVolume(
          volumeRecords({
            parentId: 2,
            name: "a.txt",
            fileId: 30,
            content: encode("hello"),
            finderInfo: { type: "slnk", creator: "rhap" },
          }),
          {
            overflow: [{ fileId: 30, startBlock: 5, extents: [{ start: 6, count: 1 }] }],
            // The record's key is 16 bytes, so its data fork's total blocks sit at 2 + 16 + 100.
            editLeaf: (leaf, offsets) =>
              new DataView(leaf.buffer, leaf.byteOffset).setUint32(offsets[1]! + 118, 100),
          },
        ),
      );
      const listing = await listDiskImage(bytesSource(image));
      expect(rows(listing.entries)).toEqual([{ path: "a.txt", directory: false, link: "hello" }]);
      expect(decode(await listing.readFile("a.txt", 1024))).toBe("hello");
    });

    it("refuses an overflow record that names no extents", async () => {
      await expect(
        read({ overflow: [{ ...second, extents: [] }, second, third] }),
      ).rejects.toMatchObject({ code: "diskImageDamaged" });
    });

    it("refuses an overflow record that is one byte long", async () => {
      const image = rawImage(
        hfsVolume(volumeRecords(file), {
          overflow: [second, third],
          editOverflowLeaf: (leaf) => setLeafOffset(leaf, 1, 15),
        }),
      );
      expect(await failureCode(image)).toBe("diskImageDamaged");
    });
  });
});
