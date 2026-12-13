// Ported from t3code (MIT), apps/web/src/components/files/binaryPreview.worker.ts @ 5769aab5. See ../LICENSE.t3code
/* oxlint-disable complexity, max-depth -- one linear header parser; splitting it would scatter the shared cursor state */
import { PreviewError } from "../preview-failure";
import { ARCHIVE_ENTRY_MAX_BYTES, ARCHIVE_MAX_ENTRIES } from "../zip/bounded-zip";
import type { ArchiveEntry, ArchiveFiles } from "./archive-protocol";

const MAX_METADATA_BYTES = 65536;

// Historic SunOS/BSD tar summed header bytes as signed chars, so accept either sum. A blank
// field reads as 0, which high-bit bytes can bring the signed sum to, so 0 never matches it.
function tarChecksumMatches(bytes: Uint8Array<ArrayBuffer>, offset: number, stored: number) {
  let checksum = 0;
  let signedChecksum = 0;
  for (let index = 0; index < 512; index++) {
    const byte = index >= 148 && index < 156 ? 32 : (bytes[offset + index] ?? 0);
    checksum += byte;
    signedChecksum += byte < 128 ? byte : byte - 256;
  }
  return stored === checksum || (stored !== 0 && stored === signedChecksum);
}

// A TAR gzipped under a plain .gz name is recognized by a first header whose checksum holds.
export function startsWithTarHeader(bytes: Uint8Array<ArrayBuffer>): boolean {
  if (bytes.length < 512) return false;
  const field = new TextDecoder().decode(bytes.subarray(148, 156)).split("\0", 1)[0]?.trim() ?? "";
  return /^[0-7]+$/.test(field) && tarChecksumMatches(bytes, 0, Number.parseInt(field, 8));
}

/** Lists a TAR and fills `files` with each regular entry's bytes (or its size past the entry cap). */
export function tarEntries(bytes: Uint8Array<ArrayBuffer>, files: ArchiveFiles): ArchiveEntry[] {
  const entries: ArchiveEntry[] = [];
  // EF BB BF at the start of a TAR field is part of the name, not a stream BOM.
  const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });
  const text = (offset: number, length: number) =>
    utf8.decode(bytes.subarray(offset, offset + length)).split("\0", 1)[0] ?? "";
  const number = (offset: number, length: number) => {
    const value = text(offset, length).trim();
    if (!/^[0-7]*$/.test(value)) throw new PreviewError("tarNumericFormat");
    return Number.parseInt(value || "0", 8);
  };
  const gnuNumber = (offset: number, length: number) => {
    const first = bytes[offset] ?? 0;
    if ((first & 0x80) === 0) return number(offset, length);
    let value = BigInt(first & 0x40 ? first - 0x100 : first & 0x7f);
    for (let index = 1; index < length; index++)
      value = (value << 8n) | BigInt(bytes[offset + index] ?? 0);
    return Number(value);
  };
  let longPath: string | null = null;
  let longLink: string | null = null;
  const globalPax: Record<string, string> = {};
  let localPax: Record<string, string> = {};
  // GNU sparse PAX members store a sparse map and packed data, not the file's bytes.
  let localSparse = false;
  // Their header may hold a placeholder name; GNU.sparse.name holds the file's real one.
  let localSparseName: string | null = null;
  let offset = 0;
  let endBlock = false;
  while (offset + 512 <= bytes.length) {
    if (bytes.subarray(offset, offset + 512).every((byte) => byte === 0)) {
      endBlock = true;
      break;
    }
    if (entries.length >= ARCHIVE_MAX_ENTRIES) throw new PreviewError("archiveTooManyEntries");
    if (!tarChecksumMatches(bytes, offset, number(offset + 148, 8)))
      throw new PreviewError("tarHeaderDamaged");
    const type = text(offset + 156, 1);
    const metadata = type === "L" || type === "K" || type === "x" || type === "g";
    const attributes: Record<string, string> = metadata ? {} : { ...globalPax, ...localPax };
    const size = attributes.size ? Number(attributes.size) : gnuNumber(offset + 124, 12);
    if (attributes.size && !/^\d+$/.test(attributes.size))
      throw new PreviewError("archiveEntryDamaged");
    const prefix =
      text(offset + 257, 6) === "ustar" && text(offset + 263, 2) === "00"
        ? text(offset + 345, 155)
        : "";
    const path =
      attributes.path || longPath || [prefix, text(offset, 100)].filter(Boolean).join("/");
    const linkpath = attributes.linkpath ?? longLink ?? text(offset + 157, 100);
    const sparse = !metadata && localSparse;
    const sparseName = localSparseName;
    if (!metadata) {
      longLink = null;
      longPath = null;
      localPax = {};
      localSparse = false;
      localSparseName = null;
    }
    if (
      path.length > 1024 ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      offset + 512 + size > bytes.length
    )
      throw new PreviewError("archiveEntryDamaged");
    // GNU long names and PAX blocks are read whole, so one header cannot ask for more than this.
    if ((type === "L" || type === "K") && size > MAX_METADATA_BYTES)
      throw new PreviewError("archiveMetadataTooLarge");
    const content = bytes.subarray(offset + 512, offset + 512 + size);
    if (type === "L") longPath = utf8.decode(content).split("\0", 1)[0] ?? "";
    else if (type === "K") longLink = utf8.decode(content).split("\0", 1)[0] ?? "";
    else if (type === "x" || type === "g") {
      if (size > MAX_METADATA_BYTES) throw new PreviewError("archiveMetadataTooLarge");
      for (let cursor = 0; cursor < content.length; ) {
        const separator = content.indexOf(32, cursor);
        if (separator < cursor || separator - cursor > 10)
          throw new PreviewError("tarMetadataDamaged");
        const lengthText = new TextDecoder().decode(content.subarray(cursor, separator));
        const length = Number(lengthText);
        const end = cursor + length;
        if (
          !/^[1-9]\d*$/.test(lengthText) ||
          !Number.isSafeInteger(length) ||
          end > content.length ||
          end <= separator + 1 ||
          content[end - 1] !== 10
        )
          throw new PreviewError("tarMetadataDamaged");
        const record = new TextDecoder().decode(content.subarray(separator + 1, end - 1));
        const equals = record.indexOf("=");
        if (equals < 1) throw new PreviewError("tarMetadataDamaged");
        const key = record.slice(0, equals);
        const value = record.slice(equals + 1);
        if (type === "x" && key.startsWith("GNU.sparse.")) localSparse = true;
        if (type === "x" && key === "GNU.sparse.name") localSparseName = value;
        if (["path", "linkpath", "size", "mtime"].includes(key)) {
          if (type === "x") localPax[key] = value;
          else if (value || key === "linkpath") globalPax[key] = value;
          else delete globalPax[key];
        }
        cursor = end;
      }
    } else if (sparse) {
      files.delete(sparseName || path);
    } else if (
      type === "" ||
      type === "0" ||
      // Contiguous files are regular files to every extractor.
      type === "7" ||
      type === "5" ||
      // A hard link shares an earlier member's bytes; one without that member is skipped.
      (type === "1" && linkpath && files.has(linkpath))
    ) {
      if (attributes.mtime && !/^[+-]?\d+(?:\.\d+)?$/.test(attributes.mtime))
        throw new PreviewError("tarMetadataDamaged");
      const modified =
        (attributes.mtime ? Number(attributes.mtime) : gnuNumber(offset + 136, 12)) * 1000;
      const date = new Date(modified);
      const linked = type === "1" ? files.get(linkpath) : undefined;
      // Old (v7) archives mark a folder only by a trailing slash on a plain member.
      const directory = type === "5" || (type !== "1" && path.endsWith("/"));
      entries.push({
        path,
        size: typeof linked === "number" ? linked : (linked?.length ?? size),
        directory,
        modified: Number.isNaN(date.getTime()) ? null : date.toISOString(),
      });
      if (directory) {
        files.delete(path);
        files.delete(path.replace(/\/+$/, ""));
      } else files.set(path, linked ?? (size > ARCHIVE_ENTRY_MAX_BYTES ? size : content.slice()));
    } else {
      files.delete(path);
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  // A cut inside a later header leaves fewer than 512 bytes. A missing end block at a block
  // boundary is common, but leftover data that is not zero padding means the archive is cut.
  if (!endBlock && offset < bytes.length && bytes.subarray(offset).some((byte) => byte !== 0))
    throw new PreviewError("tarHeaderDamaged");
  // Appended members (`tar -r`/`-u`) replace earlier ones with the same path, as extraction does.
  const last = new Map(entries.map((entry, index) => [entry.path, index] as const));
  const listed = entries.filter(
    (entry, index) => last.get(entry.path) === index && (entry.directory || files.has(entry.path)),
  );
  if (listed.length === 0) throw new PreviewError("archiveEmpty");
  return listed;
}
