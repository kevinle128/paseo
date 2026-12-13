// Ported from t3code (MIT), apps/web/src/components/files/BinaryViewer.tsx @ 5769aab5. See ../LICENSE.t3code
import { compareArchiveRows, type ArchiveEntry } from "./archive-protocol";

export interface ArchiveRow {
  path: string;
  entryPath: string;
  directory: boolean;
  size: number;
  modified: string | null;
  link?: string | undefined;
}

/**
 * The rows directly inside `folder` ("" or "a/b/"), folders first. Entry names are display text
 * only: nothing here resolves `..` or joins a name to a path.
 */
export function archiveFolderRows(entries: readonly ArchiveEntry[], folder: string): ArchiveRow[] {
  const children = new Map<string, ArchiveRow>();
  for (const item of entries) {
    // Give directories a trailing slash so the root marker "." normalizes like "./".
    const memberPath = item.directory ? `${item.path}/` : item.path;
    const name = memberPath
      .split("/")
      .filter(
        (segment, index, segments) => segment && (segment !== "." || index === segments.length - 1),
      )
      .join("/");
    if (!name.startsWith(folder)) continue;
    const rest = name.slice(folder.length);
    if (!rest) continue;
    const slash = rest.indexOf("/");
    const path = slash < 0 ? name : `${folder}${rest.slice(0, slash)}`;
    const directory = slash >= 0 || item.directory;
    // Files stay keyed by their raw name so `/a.txt` and `a.txt` remain two openable rows.
    const key = directory ? `d:${path}` : `f:${item.path}`;
    const previous = children.get(key);
    if (previous && directory) {
      previous.size += item.size;
      if (slash < 0 && item.directory) previous.modified = item.modified;
    } else {
      children.set(key, {
        path,
        entryPath: item.path,
        directory,
        size: item.size,
        // A folder inferred from a descendant has no date of its own.
        modified: slash < 0 ? item.modified : null,
        link: directory ? undefined : item.link,
      });
    }
  }
  return [...children.values()].sort(compareArchiveRows);
}

/** The key of a row in a list: folders by path, files by their raw entry name. */
export function archiveRowKey(row: ArchiveRow): string {
  return row.directory ? `d:${row.path}` : `f:${row.entryPath}`;
}
