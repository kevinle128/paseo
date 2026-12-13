// Ported from t3code (MIT), apps/web/src/components/files/binaryPreview.worker.ts @ 5769aab5. See ../LICENSE.t3code
import { BINARY_PREVIEW_MAX_BYTES } from "../limits";
import { PreviewError } from "../preview-failure";
import { ARCHIVE_ENTRY_MAX_BYTES, boundedZip } from "../zip/bounded-zip";
import type { ArchiveEntry, ArchiveFiles } from "./archive-protocol";
import { gunzip } from "./gunzip";
import { startsWithTarHeader, tarEntries } from "./tar";

/** The bytes of one listed entry. */
export function readArchiveEntry(files: ArchiveFiles, path: string): Uint8Array<ArrayBuffer> {
  const bytes = files.get(path);
  if (bytes === undefined) throw new PreviewError("archiveEntryUnavailable");
  if (typeof bytes === "number" || bytes.length > ARCHIVE_ENTRY_MAX_BYTES)
    throw new PreviewError("archiveEntryTooLarge");
  return bytes;
}

/**
 * Lists the archive and fills `files`. Throws a PreviewError (a ZipError for ZIP), or the
 * DecompressionStream error for broken gzip.
 */
export async function openArchive(
  name: string,
  bytes: ArrayBuffer,
  password: string | undefined,
  files: ArchiveFiles,
): Promise<ArchiveEntry[]> {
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
    return [...archive].map(([path, file]) => {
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
  }
  if (
    /\.(gz|tgz)$/i.test(name) ||
    (bytes.byteLength >= 2 && new DataView(bytes).getUint16(0) === 0x1f8b)
  ) {
    const inflated = await gunzip(bytes);
    if (/\.(tar\.gz|tgz)$/i.test(name)) return tarEntries(inflated, files);
    const path = name.replace(/\.gz$/i, "") || "contents";
    if (/\.tar$/i.test(path) || startsWithTarHeader(inflated)) return tarEntries(inflated, files);
    files.set(path, inflated);
    return [{ path, size: inflated.length, directory: false, modified: null }];
  }
  return tarEntries(new Uint8Array(bytes), files);
}
