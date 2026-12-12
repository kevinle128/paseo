import { useEffect, useRef, useState } from "react";

/**
 * The file a file panel shows. Stable for the life of the tab's target. The stat fields hold the
 * latest version Paseo knows; read them while rendering. Changing them does not re-render the
 * panel: `watch`, or a re-render from the read hooks, is how a panel learns they changed.
 */
export interface PluginFile {
  /** Absolute path on the host. */
  readonly path: string;
  readonly name: string;
  /** Lowercase, without the dot; empty when the name has none. */
  readonly extension: string;
  readonly size: number;
  readonly modifiedAt: string;
  readonly mimeType: string;
  /** Reads the file as UTF-8. A byte order mark is dropped here and written back by `writeText`. */
  readText(): Promise<string>;
  readBytes(): Promise<Uint8Array>;
  /**
   * Reads up to `length` bytes (1 to 4 MiB) at `offset`, for files too large to read whole. An
   * `offset` at or past the end returns no bytes; a range that crosses the end is cut there.
   * Pass the previous range's `revision` as `expectedRevision` to read one version of the file:
   * when the file changed meanwhile this rejects with `PluginFileConflictError`, and the caller
   * starts again from its first range. Rejects with `PluginFileDeletedError` when the file is
   * gone, and with an "update the host" error when the host is too old to read ranges.
   */
  readRange(
    offset: number,
    length: number,
    options?: PluginFileReadRangeOptions,
  ): Promise<PluginFileRange>;
  /**
   * A local URL of the file's current bytes, for `DocumentFrame` and images. Paseo owns it: it stays
   * valid until a URL of a newer version or a refreshed URL resolves, or the tab closes.
   */
  url(options?: PluginFileUrlOptions): Promise<string>;
  /**
   * Writes the file if it has not changed since this handle last read or wrote it. Otherwise
   * rejects with `PluginFileConflictError`; `force: true` writes anyway. Rejects with
   * `PluginFileDeletedError` when the file is gone.
   */
  writeText(text: string, options?: PluginFileWriteOptions): Promise<void>;
  writeBytes(bytes: Uint8Array, options?: PluginFileWriteOptions): Promise<void>;
  /**
   * Calls `listener` when the file changes on disk or is deleted. This handle's own writes do not
   * notify. A deletion is reported once a read confirms it; the panel stays mounted. Returns the
   * unsubscribe function.
   */
  watch(listener: (event: PluginFileEvent) => void): () => void;
}

export interface PluginFileUrlOptions {
  /** Read the file again and make a new URL, also when the version is unchanged. */
  refresh?: boolean;
}

export interface PluginFileReadRangeOptions {
  /** The `revision` of an earlier range of the same file. */
  expectedRevision?: string;
  /** Aborting rejects the call and discards the bytes. */
  signal?: AbortSignal;
}

export interface PluginFileRange {
  bytes: Uint8Array;
  /** Size of the whole file when this range was read. */
  size: number;
  /** Identifies the version of the file this range came from. */
  revision: string;
}

export interface PluginFileWriteOptions {
  force?: boolean;
}

/** What happened to the file on disk. Switch on `type`; later versions may add fields. */
export type PluginFileEvent = { type: "changed" } | { type: "deleted" };

/** The file changed on disk since the handle last read or wrote it. */
export class PluginFileConflictError extends Error {
  constructor(message = "The file changed on disk.") {
    super(message);
    this.name = "PluginFileConflictError";
  }
}

/** The file was deleted on disk. */
export class PluginFileDeletedError extends Error {
  constructor(message = "The file was deleted.") {
    super(message);
    this.name = "PluginFileDeletedError";
  }
}

export type PluginFileTextState =
  | { status: "loading" }
  | { status: "ready"; text: string }
  | { status: "error"; error: Error };

export type PluginFileBytesState =
  | { status: "loading" }
  | { status: "ready"; bytes: Uint8Array }
  | { status: "error"; error: Error };

export type PluginFileUrlState =
  | { status: "loading" }
  | { status: "ready"; url: string }
  | { status: "error"; error: Error };

/**
 * The file's text, re-read when it changes on disk. Keeps the current text during a re-read. A
 * deleted file is an error holding a `PluginFileDeletedError`.
 */
export function useFileText(file: PluginFile): PluginFileTextState {
  const state = useFileRead(file, "text");
  return state.status === "ready" ? { status: "ready", text: state.value as string } : state;
}

/**
 * The file's bytes, re-read when it changes on disk. Keeps the current bytes during a re-read. A
 * deleted file is an error holding a `PluginFileDeletedError`.
 */
export function useFileBytes(file: PluginFile): PluginFileBytesState {
  const state = useFileRead(file, "bytes");
  return state.status === "ready" ? { status: "ready", bytes: state.value as Uint8Array } : state;
}

/**
 * A local URL of the file, replaced when it changes on disk. A deleted file is an error holding a
 * `PluginFileDeletedError`. Raising `refreshKey` reads the file again and makes a new URL, and the state is
 * `loading` until that read settles.
 */
export function useFileUrl(
  file: PluginFile,
  options?: { refreshKey?: number },
): PluginFileUrlState {
  const state = useFileRead(file, "url", options?.refreshKey ?? 0);
  return state.status === "ready" ? { status: "ready", url: state.value as string } : state;
}

type FileRead = "text" | "bytes" | "url";
type FileReadState =
  | { status: "loading" }
  | { status: "ready"; value: string | Uint8Array }
  | { status: "error"; error: Error };

function useFileRead(file: PluginFile, read: FileRead, refreshKey = 0): FileReadState {
  const [state, setState] = useState<{
    file: PluginFile;
    read: FileRead;
    refreshKey: number;
    state: FileReadState;
  }>(() => ({ file, read, refreshKey, state: { status: "loading" } }));
  // The key the last effect ran with; a different key on the next run is a refresh request.
  const lastRefreshKey = useRef(refreshKey);
  useEffect(() => {
    let generation = 0;
    let active = true;
    let refresh = lastRefreshKey.current !== refreshKey;
    lastRefreshKey.current = refreshKey;
    const load = async () => {
      const current = ++generation;
      const refreshing = refresh;
      refresh = false;
      let next: FileReadState;
      try {
        next = { status: "ready", value: await readFile(file, read, refreshing) };
      } catch (error) {
        next = { status: "error", error: asError(error) };
      }
      if (active && current === generation) setState({ file, read, refreshKey, state: next });
    };
    void load();
    const unwatch = file.watch((event) => {
      if (event.type === "changed") {
        void load();
        return;
      }
      generation += 1;
      setState({
        file,
        read,
        refreshKey,
        state: { status: "error", error: new PluginFileDeletedError() },
      });
    });
    return () => {
      active = false;
      unwatch();
    };
  }, [file, read, refreshKey]);
  // A new refresh key shows Loading until the read it asked for settles, so a retry never leaves
  // the previous error or URL on screen.
  const current = state.file === file && state.read === read && state.refreshKey === refreshKey;
  return current ? state.state : { status: "loading" };
}

function readFile(
  file: PluginFile,
  read: FileRead,
  refresh: boolean,
): Promise<string | Uint8Array> {
  if (read === "text") return file.readText();
  if (read === "bytes") return file.readBytes();
  return file.url(refresh ? { refresh: true } : undefined);
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
