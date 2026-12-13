import { readFile } from "node:fs/promises";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { PreviewError } from "../preview-failure";
import type { ArchiveFiles } from "./archive-protocol";
import { openArchive, type OpenedArchive } from "./open-archive";
import { exactBuffer, gzipBytes, tarBytes } from "./testing";

const encode = (value: string) => new TextEncoder().encode(value);

async function demoImage(): Promise<ArrayBuffer> {
  const file = await readFile(
    new URL("../../../../e2e/fixtures/disk-images/demo.dmg", import.meta.url),
  );
  return exactBuffer(new Uint8Array(file));
}

const entryPaths = (opened: OpenedArchive) => opened.entries.map((entry) => entry.path);

async function failureCode(action: Promise<unknown>): Promise<string | undefined> {
  try {
    await action;
  } catch (cause) {
    return cause instanceof PreviewError ? cause.code : String(cause);
  }
  return undefined;
}

describe("openArchive", () => {
  it("routes a .dmg name to the disk image reader", async () => {
    const files: ArchiveFiles = new Map();
    const opened = await openArchive("demo.dmg", await demoImage(), undefined, files);
    expect(opened.diskImage?.volume).toBe("Demo 1.0");
    expect(opened.entries).toHaveLength(8);
    expect(files.size).toBe(0);
  });

  it("finds a renamed disk image by its trailer", async () => {
    const opened = await openArchive("installer.tar", await demoImage(), undefined, new Map());
    expect(opened.diskImage?.volume).toBe("Demo 1.0");
    expect(opened.entries).toHaveLength(8);
  });

  it("reads a .dmg without a trailer as a disk image, not as TAR", async () => {
    const zip = new JSZip();
    zip.file("a.txt", "a".repeat(1024));
    const bytes = await zip.generateAsync({ type: "uint8array", compression: "STORE" });
    expect(await failureCode(openArchive("x.dmg", exactBuffer(bytes), undefined, new Map()))).toBe(
      "diskImageUnsupported",
    );
    expect(
      await failureCode(openArchive("x.dmg", new ArrayBuffer(100), undefined, new Map())),
    ).toBe("diskImageDamaged");
  });

  it("keeps a TAR whose last block starts with the disk image trailer bytes", async () => {
    const payload = new Uint8Array(512);
    payload.set(encode("koly"));
    const full = tarBytes([{ path: "k.txt", bytes: payload }]);
    // No end blocks: the last 512 bytes are the payload block.
    const cut = full.slice(0, full.length - 1024);
    for (const name of ["a.tar", "a.bin"]) {
      const opened = await openArchive(name, exactBuffer(cut), undefined, new Map());
      expect(opened.diskImage).toBeUndefined();
      expect(opened.entries.map((entry) => entry.path)).toEqual(["k.txt"]);
    }
  });

  it("keeps ZIP, gzip and TAR results without a disk image", async () => {
    const zip = new JSZip();
    zip.file("a.txt", "hi");
    const zipped = await zip.generateAsync({ type: "uint8array" });
    const tar = tarBytes([{ path: "t.txt", bytes: encode("hi") }]);
    const gzipped = await gzipBytes(encode("plain"));
    const results = await Promise.all([
      openArchive("a.zip", exactBuffer(zipped), undefined, new Map()),
      openArchive("a.tar", exactBuffer(tar), undefined, new Map()),
      openArchive("a.txt.gz", exactBuffer(gzipped), undefined, new Map()),
    ]);
    expect(results.map(entryPaths)).toEqual([["a.txt"], ["t.txt"], ["a.txt"]]);
    for (const opened of results) expect(opened.diskImage).toBeUndefined();
  });
});
