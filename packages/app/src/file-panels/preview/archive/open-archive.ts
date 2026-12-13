// Ported from t3code (MIT), apps/web/src/components/files/binaryPreview.worker.ts @ 5769aab5. See ../LICENSE.t3code
import { BINARY_PREVIEW_MAX_BYTES } from "../limits";
import { PreviewError } from "../preview-failure";
import { ARCHIVE_ENTRY_MAX_BYTES, boundedZip } from "../zip/bounded-zip";
import type { ArchiveEntry, ArchiveFiles } from "./archive-protocol";
import { bytesSource, listDiskImage, type DiskImageListing } from "./disk-image";
import { gunzip } from "./gunzip";
import { startsWithTarHeader, tarEntries } from "./tar";

export interface OpenedArchive {
  readonly entries: ArchiveEntry[];
  /** Set when the bytes are a disk image; its files are read on request, not kept in `files`. */
  readonly diskImage?: DiskImageListing;
}

/** The bytes of one listed entry. */
export function readArchiveEntry(files: ArchiveFiles, path: string): Uint8Array<ArrayBuffer> {
  const bytes = files.get(path);
  if (bytes === undefined) throw new PreviewError("archiveEntryUnavailable");
  if (typeof bytes === "number" || bytes.length > ARCHIVE_ENTRY_MAX_BYTES)
    throw new PreviewError("archiveEntryTooLarge");
  return bytes;
}

/**
 * Lists the archive and fills `files`. A disk image is listed without unpacking its files: the
 * result holds its listing, and the files are read on request. Throws a PreviewError (a ZipError
 * for ZIP), or the DecompressionStream error for broken gzip.
 */
export async function openArchive(
  name: string,
  bytes: ArrayBuffer,
  password: string | undefined,
  files: ArchiveFiles,
): Promise<OpenedArchive> {
  if (/\.dmg$/i.test(name)) return openDiskImage(bytes);
  if (
    /\.(zip|jar)$/i.test(name) ||
    (bytes.byteLength >= 4 &&
      [0x04034b50, 0x06054b50].includes(new DataView(bytes).getUint32(0, true)))
  ) {
    const archive = await boundedZip(bytes, BINARY_PREVIEW_MAX_BYTES, {
      password,
      maxFileBytes: Infinity,
      totalLimit: Math.max(BINARY_PREVIEW_MAX_BYTES, bytes.byteLength),
    });
    const entries = [...archive].map(([path, file]) => {
      files.set(path, file.bytes);
      return {
        path,
        size: file.bytes.length,
        directory: file.directory,
        // ZIP stores wall-clock time without a zone, while JSZip reads those fields as UTC.
        // Omitting "Z" marks the timestamp as wall-clock so the viewer formats its calendar date.
        // DOS dates start in 1980; an unset (all zero) field reads as 30 Nov 1979, so it has none.
        modified:
          Number.isNaN(file.date.getTime()) || file.date.getUTCFullYear() < 1980
            ? null
            : file.date.toISOString().slice(0, -1),
      };
    });
    return { entries };
  }
  if (
    /\.(gz|tgz)$/i.test(name) ||
    (bytes.byteLength >= 2 && new DataView(bytes).getUint16(0) === 0x1f8b)
  ) {
    const inflated = await gunzip(bytes);
    if (/\.(tar\.gz|tgz)$/i.test(name)) return { entries: tarEntries(inflated, files) };
    const path = name.replace(/\.gz$/i, "") || "contents";
    if (/\.tar$/i.test(path) || startsWithTarHeader(inflated))
      return { entries: tarEntries(inflated, files) };
    files.set(path, inflated);
    return { entries: [{ path, size: inflated.length, directory: false, modified: null }] };
  }
  // A disk image whose name did not say so ends in a UDIF "koly" trailer. A TAR with no end blocks
  // can end in a payload block that starts with the same bytes, so a valid first TAR header wins.
  if (
    bytes.byteLength >= 512 &&
    new DataView(bytes, bytes.byteLength - 512).getUint32(0) === 0x6b6f6c79 &&
    !startsWithTarHeader(new Uint8Array(bytes))
  )
    return openDiskImage(bytes);
  return { entries: tarEntries(new Uint8Array(bytes), files) };
}

async function openDiskImage(bytes: ArrayBuffer): Promise<OpenedArchive> {
  const diskImage = await listDiskImage(bytesSource(new Uint8Array(bytes)));
  return { entries: diskImage.entries, diskImage };
}
