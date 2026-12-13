import { readFile } from "node:fs/promises";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { boundedArchive } from "../office/office-archive";
import { openDocument } from "./open-document";
import { unlockOpenDocument } from "./open-document-encryption";

const ODF_NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
const odtContent = (body: string) =>
  `<office:document-content ${ODF_NS}><office:body><office:text>${body}</office:text></office:body></office:document-content>`;

/** The password of `locked.odt` is `open me`. */
async function openLocked(password?: string) {
  const file = await readFile(new URL("./test-fixtures/locked.odt", import.meta.url));
  // The zip directory check needs an exact ArrayBuffer, not a Node Buffer on a shared pool.
  const bytes = file.buffer.slice(
    file.byteOffset,
    file.byteOffset + file.byteLength,
  ) as ArrayBuffer;
  return (await boundedArchive({ type: "open", kind: "odt", bytes }, password)).archive;
}

async function rewriteManifest(archive: JSZip, from: string, to: string) {
  const manifest = await archive.file("META-INF/manifest.xml")!.async("string");
  expect(manifest).toContain(from);
  archive.file("META-INF/manifest.xml", manifest.replace(from, to));
}

describe("unlockOpenDocument", () => {
  it("asks for the password of an encrypted document", async () => {
    const archive = await openLocked();
    await expect(unlockOpenDocument(archive)).rejects.toMatchObject({ code: "passwordRequired" });
  });

  it("refuses a wrong password", async () => {
    const archive = await openLocked("wrong");
    await expect(unlockOpenDocument(archive, "wrong")).rejects.toMatchObject({
      code: "passwordIncorrect",
    });
  });

  it("decrypts the document with the right password", async () => {
    const archive = await openLocked("open me");
    await unlockOpenDocument(archive, "open me");
    const document = await openDocument(archive, "odt");
    expect(document.pages).toHaveLength(1);
    expect(document.pages[0]!.html).toBe("<p>Unlocked Writer</p>");
  });

  it("refuses a cipher it cannot open", async () => {
    const archive = await openLocked("open me");
    await rewriteManifest(archive, "#aes256-cbc", "#tripledes-cbc");
    await expect(unlockOpenDocument(archive, "open me")).rejects.toMatchObject({
      code: "encryptionUnsupported",
    });
  });

  it("refuses a key derivation past the work limit", async () => {
    const archive = await openLocked("open me");
    await rewriteManifest(
      archive,
      'manifest:iteration-count="1024"',
      'manifest:iteration-count="2000000"',
    );
    await expect(unlockOpenDocument(archive, "open me")).rejects.toMatchObject({
      code: "officeDecryptionLimit",
    });
  });

  it("refuses a manifest that names an encoding the engine does not know", async () => {
    const archive = await openLocked("open me");
    const manifest = await archive.file("META-INF/manifest.xml")!.async("string");
    archive.file(
      "META-INF/manifest.xml",
      `<?xml version="1.0" encoding="not-a-charset"?>${manifest}`,
    );
    await expect(unlockOpenDocument(archive, "open me")).rejects.toMatchObject({
      code: "officeInvalid",
    });
  });

  it("refuses a whole-package encrypted document", async () => {
    const archive = await openLocked("open me");
    await rewriteManifest(
      archive,
      'manifest:full-path="content.xml"',
      'manifest:full-path="encrypted-package"',
    );
    await expect(unlockOpenDocument(archive, "open me")).rejects.toMatchObject({
      code: "encryptionUnsupported",
    });
  });

  it("refuses many parts whose key derivations add up past the work limit", async () => {
    const archive = await openLocked("open me");
    const manifest = await archive.file("META-INF/manifest.xml")!.async("string");
    const entry = /<manifest:file-entry[\s\S]*<\/manifest:file-entry>/.exec(manifest)![0];
    const heavy = entry.replace(
      'manifest:iteration-count="1024"',
      'manifest:iteration-count="1000000"',
    );
    archive.file("META-INF/manifest.xml", manifest.replace(entry, heavy.repeat(3)));
    await expect(unlockOpenDocument(archive, "open me")).rejects.toMatchObject({
      code: "officeDecryptionLimit",
    });
  });

  it("refuses plaintext that fits alone but not with the unencrypted parts", async () => {
    const archive = await openLocked("open me");
    const manifest = await archive.file("META-INF/manifest.xml")!.async("string");
    const entry = /<manifest:file-entry[^>]*manifest:full-path="content.xml"[^>]*>/.exec(
      manifest,
    )![0];
    const declared = entry.replace(/manifest:size="\d+"/, `manifest:size="${8 * 1024 * 1024}"`);
    expect(declared).not.toBe(entry);
    archive.file("META-INF/manifest.xml", manifest.replace(entry, declared));
    // Each group stays under 50 MiB; together they pass it.
    archive.file("Pictures/large.png", new Uint8Array(43 * 1024 * 1024));
    await expect(unlockOpenDocument(archive, "open me")).rejects.toMatchObject({
      code: "officeTooLargeExpanded",
    });
  });

  it("opens an archive with no encrypted parts", async () => {
    const archive = new JSZip().file("content.xml", odtContent("<text:p>Plain</text:p>"));
    await unlockOpenDocument(archive);
    const document = await openDocument(archive, "odt");
    expect(document.pages[0]!.html).toBe("<p>Plain</p>");
  });
});
