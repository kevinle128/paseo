// Ported from t3code (MIT), apps/mobile/src/features/files/ZipArchiveView.test.tsx @ 5769aab5. See ../LICENSE.t3code
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { openZipArchive } from "./zip-archive";
import { exactBuffer } from "./testing";

const FIRST_ZIP =
  "UEsDBBQAAAAAAAAAIVyzyFShFgAAABYAAAAJAAAAZmlyc3QudHh0Rmlyc3QgYXJjaGl2ZSBjb250ZW50c1BLAQIUAxQAAAAAAAAAIVyzyFShFgAAABYAAAAJAAAAAAAAAAAAAACAAQAAAABmaXJzdC50eHRQSwUGAAAAAAEAAQA3AAAAPQAAAAAA";

function base64Bytes(value: string): ArrayBuffer {
  return exactBuffer(Uint8Array.from(atob(value), (character) => character.charCodeAt(0)));
}

describe("openZipArchive", () => {
  it("lists a ZIP and returns its entry bytes", async () => {
    const result = await openZipArchive(base64Bytes(FIRST_ZIP), new AbortController().signal);
    if (result.status !== "ready") throw new Error("Expected a listing");
    expect(result.fileCount).toBe(1);
    expect(result.entries.map((entry) => entry.path)).toEqual(["first.txt"]);
    expect(new TextDecoder().decode(result.entries[0]?.bytes)).toBe("First archive contents");
  });

  it("asks for a password, rejects a wrong one, opens with the right one", async () => {
    const { Uint8ArrayWriter, TextReader, ZipWriter } =
      await import("@zip.js/zip.js/index-native.cjs");
    const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
    await writer.add("secret.txt", new TextReader("Unlocked ZIP"), { password: "open me" });
    const bytes = exactBuffer(await writer.close());
    const signal = new AbortController().signal;

    expect(await openZipArchive(bytes, signal)).toEqual({ status: "locked", incorrect: false });
    expect(await openZipArchive(bytes, signal, "wrong")).toEqual({
      status: "locked",
      incorrect: true,
    });
    const opened = await openZipArchive(bytes, signal, "open me");
    if (opened.status !== "ready") throw new Error("Expected a listing");
    expect(opened.entries.map((entry) => entry.path)).toEqual(["secret.txt"]);
  });

  it("stops when aborted", async () => {
    const controller = new AbortController();
    const reason = new Error("The reader left");
    controller.abort(reason);
    await expect(openZipArchive(base64Bytes(FIRST_ZIP), controller.signal)).rejects.toBe(reason);
  });

  it("lists a ZIP entry written as ../escape.txt as escape.txt", async () => {
    const bytes = await new JSZip()
      .file("../escape.txt", "e")
      .file("/abs/root.txt", "r")
      .generateAsync({ type: "arraybuffer", compression: "STORE" });
    const result = await openZipArchive(bytes, new AbortController().signal);
    if (result.status !== "ready") throw new Error("Expected a listing");
    const files = result.entries.filter((entry) => !entry.isDirectory);
    expect(files.map((entry) => entry.path)).toEqual(["escape.txt", "/abs/root.txt"]);
    expect(files.map((entry) => new TextDecoder().decode(entry.bytes))).toEqual(["e", "r"]);
  });

  it("refuses a ZIP that expands past the ratio limit", async () => {
    const bytes = await new JSZip()
      .file("zeros.bin", new Uint8Array(10 * 1024 * 1024))
      .generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
    await expect(openZipArchive(bytes, new AbortController().signal)).rejects.toMatchObject({
      code: "archiveExpandedTooLarge",
    });
  });
});
