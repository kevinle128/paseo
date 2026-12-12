// Ported from t3code (MIT), packages/client-runtime/src/zip/boundedZip.test.ts @ 5769aab5. See ../LICENSE.t3code
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { boundedZip } from "./bounded-zip";

describe("boundedZip", () => {
  it("enforces xmlLimit case-insensitively on unencrypted and encrypted ZIP entries", async () => {
    const payload = "x".repeat(200);
    const bytes = await new JSZip()
      .file("word/document.XML", payload)
      .generateAsync({ type: "arraybuffer", compression: "STORE" });
    await expect(boundedZip(bytes, 1000, { xmlLimit: 100 })).rejects.toMatchObject({
      code: "archiveExpandedTooLarge",
    });

    const { Uint8ArrayWriter, TextReader, ZipWriter } =
      await import("@zip.js/zip.js/index-native.cjs");
    const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
    await writer.add("word/document.XML", new TextReader(payload), { password: "open me" });
    const encryptedBytes = (await writer.close()).buffer;
    await expect(
      boundedZip(encryptedBytes, 1000, { password: "open me", xmlLimit: 100 }),
    ).rejects.toMatchObject({
      code: "archiveExpandedTooLarge",
    });
  });

  it.each([false, true])("opens a password-protected ZIP (ZipCrypto: %s)", async (zipCrypto) => {
    const { Uint8ArrayWriter, TextReader, ZipWriter } =
      await import("@zip.js/zip.js/index-native.cjs");
    const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
    await writer.add("public.txt", new TextReader("Public"), {
      lastModDate: new Date("2025-01-01T00:00:00.000Z"),
      rawLastModDate: (44 << 25) | (12 << 21) | (3 << 16) | (14 << 11) | (15 << 5) | 8,
    });
    await writer.add("secret.txt", new TextReader("Unlocked ZIP".repeat(30)), {
      password: "open me",
      zipCrypto,
    });
    const bytes = (await writer.close()).buffer;
    await expect(boundedZip(bytes)).rejects.toMatchObject({ code: "passwordRequired" });
    await expect(boundedZip(bytes, undefined, { password: "wrong" })).rejects.toMatchObject({
      code: "passwordIncorrect",
    });
    const files = await boundedZip(bytes, undefined, { password: "open me" });
    expect(new TextDecoder().decode(files.get("public.txt")?.bytes)).toBe("Public");
    expect(files.get("public.txt")?.date.toISOString()).toBe("2024-12-03T14:15:16.000Z");
    expect(new TextDecoder().decode(files.get("secret.txt")?.bytes)).toBe(
      "Unlocked ZIP".repeat(30),
    );
    await expect(boundedZip(bytes, 50, { password: "open me" })).rejects.toMatchObject({
      code: "archiveExpandedTooLarge",
    });
  });

  describe("with an AbortSignal that has no throwIfAborted (React Native)", () => {
    const reason = new Error("The reader left");
    const nativeStyleSignal = (aborted: boolean, signalReason?: unknown) =>
      Object.assign(new EventTarget(), {
        aborted,
        reason: signalReason,
      }) as unknown as AbortSignal;

    it("rejects an aborted read with the signal's reason", async () => {
      const bytes = await new JSZip()
        .file("a.txt", "a")
        .generateAsync({ type: "arraybuffer", compression: "STORE" });

      await expect(
        boundedZip(bytes, undefined, { signal: nativeStyleSignal(true, reason) }),
      ).rejects.toBe(reason);
    });

    it("rejects an aborted read of an encrypted ZIP with the signal's reason", async () => {
      const { Uint8ArrayWriter, TextReader, ZipWriter } =
        await import("@zip.js/zip.js/index-native.cjs");
      const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
      await writer.add("secret.txt", new TextReader("Locked"), { password: "open me" });
      const bytes = (await writer.close()).buffer;

      await expect(
        boundedZip(bytes, undefined, {
          password: "open me",
          signal: nativeStyleSignal(true, reason),
        }),
      ).rejects.toBe(reason);
    });

    it("rejects with an AbortError when the signal carries no reason", async () => {
      const bytes = await new JSZip()
        .file("a.txt", "a")
        .generateAsync({ type: "arraybuffer", compression: "STORE" });

      await expect(
        boundedZip(bytes, undefined, { signal: nativeStyleSignal(true) }),
      ).rejects.toMatchObject({ name: "AbortError" });
    });
  });
});
