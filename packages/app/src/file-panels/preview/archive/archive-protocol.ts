// Ported from t3code (MIT), apps/web/src/components/files/binaryPreviewProtocol.ts @ 5769aab5. See ../LICENSE.t3code
import type { PreviewFailure } from "../preview-failure";
import type { PreviewPassword, PreviewUnlock } from "../preview-unlock";

export function formatArchiveModifiedDate(
  modified: string | null,
  locales?: Intl.LocalesArgument,
): string {
  if (!modified) return "-";
  // ZIP times are zone-less wall-clock (no "Z"); formatting them in UTC keeps their calendar
  // date even when the viewer's zone skips that hour for daylight saving time.
  const wallClock = !modified.endsWith("Z");
  const date = new Date(wallClock ? `${modified}Z` : modified);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleDateString(locales, wallClock ? { timeZone: "UTC" } : undefined);
}

export interface ArchiveEntry {
  path: string;
  size: number;
  modified: string | null;
  directory: boolean;
  /** Where a symbolic link points, when the format records it. */
  link?: string;
}

type ArchiveRowOrder = Pick<ArchiveEntry, "path" | "directory">;
let archiveNameCollator: Intl.Collator | undefined;

export function compareArchiveRows(a: ArchiveRowOrder, b: ArchiveRowOrder): number {
  if (a.directory !== b.directory) return a.directory ? -1 : 1;
  archiveNameCollator ??= new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  return archiveNameCollator.compare(a.path, b.path);
}

/** Entry payloads by raw name; an entry over the entry cap keeps only its size. */
export type ArchiveFiles = Map<string, Uint8Array<ArrayBuffer> | number>;

export type ArchiveWorkerRequest =
  | PreviewUnlock
  | { readonly type: "open"; readonly name: string; readonly bytes: ArrayBuffer }
  | { readonly type: "entry"; readonly path: string };

export type ArchiveWorkerResult =
  | PreviewPassword
  | ({ readonly type: "error" } & PreviewFailure)
  | { readonly type: "archive"; readonly entries: ArchiveEntry[]; readonly volume?: string }
  | { readonly type: "entry"; readonly path: string; readonly bytes: Uint8Array<ArrayBuffer> };
