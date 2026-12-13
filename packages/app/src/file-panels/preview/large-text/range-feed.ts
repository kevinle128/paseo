import type { PluginFile } from "@getpaseo/plugin/client";

/** The first range: enough for the first screen. */
export const FIRST_RANGE_BYTES = 16 * 1024;
/** The largest range the daemon serves, so the file streams through the window in steps of this size. */
export const RANGE_BYTES = 4 * 1024 * 1024;

export interface RangeFeed {
  /** The first range's bytes; at most FIRST_RANGE_BYTES. */
  readonly first: Uint8Array;
  /** The file size of the version this feed reads. */
  readonly sizeBytes: number;
  /** The next range of the same version, or null at the end or past `maxBytes`. */
  next(): Promise<Uint8Array | null>;
}

/**
 * Reads one version of a file range by range. Every range after the first pins the first range's
 * revision, so a file that changes on disk rejects with `PluginFileConflictError` and the caller
 * starts again. Reads stop one byte past `maxBytes`: the consumer sees the overflow and refuses the
 * file, and nothing beyond that is requested.
 */
export async function openRangeFeed(
  file: PluginFile,
  options: { maxBytes: number; signal: AbortSignal },
): Promise<RangeFeed> {
  const { signal } = options;
  const first = await file.readRange(0, FIRST_RANGE_BYTES, { signal });
  const { revision, size } = first;
  const end = options.maxBytes === Infinity ? size : Math.min(size, options.maxBytes + 1);
  let offset = first.bytes.length;
  return {
    first: first.bytes,
    sizeBytes: size,
    async next() {
      if (offset >= end) return null;
      const range = await file.readRange(offset, Math.min(RANGE_BYTES, end - offset), {
        expectedRevision: revision,
        signal,
      });
      if (range.bytes.length === 0) return null;
      offset += range.bytes.length;
      return range.bytes;
    },
  };
}
