// Ported from t3code (MIT), apps/mobile/src/features/files/ZipArchiveView.tsx @ 5769aab5. See ../LICENSE.t3code
import { BINARY_PREVIEW_MAX_BYTES } from "../limits";
import { boundedZip } from "../zip/bounded-zip";
import { ZipError } from "../zip/zip-error";
import type { ZipEntry } from "./zip-tree";

export type ZipArchiveResult =
  | { readonly status: "ready"; readonly entries: readonly ZipEntry[]; readonly fileCount: number }
  | { readonly status: "locked"; readonly incorrect: boolean };

/**
 * Lists a ZIP in this thread. Throws a PreviewError (a ZipError) or the abort reason. A ZIP that
 * asks for a password, or got a wrong one, is `locked` rather than a failure.
 */
export async function openZipArchive(
  bytes: ArrayBuffer,
  signal: AbortSignal,
  password?: string,
): Promise<ZipArchiveResult> {
  let files: Awaited<ReturnType<typeof boundedZip>>;
  try {
    files = await boundedZip(bytes, BINARY_PREVIEW_MAX_BYTES, {
      password,
      signal,
      maxFileBytes: Infinity,
      totalLimit: Math.max(BINARY_PREVIEW_MAX_BYTES, bytes.byteLength),
    });
  } catch (cause) {
    if (cause instanceof ZipError && cause.code === "passwordRequired") {
      return { status: "locked", incorrect: false };
    }
    if (cause instanceof ZipError && cause.code === "passwordIncorrect") {
      return { status: "locked", incorrect: true };
    }
    throw cause;
  }
  const entries = [...files].map(([path, file]): ZipEntry => {
    return {
      path,
      name: path.split("/").findLast(Boolean) ?? path,
      isDirectory: file.directory,
      sizeBytes: file.bytes.byteLength,
      bytes: file.bytes,
    };
  });
  return {
    status: "ready",
    entries,
    fileCount: entries.filter((entry) => !entry.isDirectory).length,
  };
}
