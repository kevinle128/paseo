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
  /**
   * Reads the file as UTF-8. A byte order mark is dropped here and written back by `writeText`.
   * Pass `maxBytes` to refuse a larger file, and `signal` to stop the read.
   */
  readText(options?: PluginFileReadOptions): Promise<string>;
  /** Reads the file's bytes. See `PluginFileReadOptions` for `maxBytes` and `signal`. */
  readBytes(options?: PluginFileReadOptions): Promise<Uint8Array>;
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

export interface PluginFileReadOptions {
  /**
   * The most bytes the read may collect. A larger file rejects with `PluginFileTooLargeError`, and
   * the read stops at the cap while bytes arrive. `Infinity` means no cap. Any value, finite or
   * `Infinity`, also lifts the 60 second time limit of the read: `signal` ends it instead. Omit it
   * to keep the time limit. A finite value is a positive integer; anything else throws
   * `RangeError` before a request is made.
   */
  maxBytes?: number;
  /** Aborting rejects the call and discards the bytes. */
  signal?: AbortSignal;
}

export interface PluginFileUrlOptions extends PluginFileReadOptions {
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

/** The file is larger than the read's `maxBytes`. `sizeBytes` is unknown when the size changed during the read. */
export class PluginFileTooLargeError extends Error {
  readonly sizeBytes: number | undefined;
  readonly maxBytes: number;

  constructor(
    sizeBytes: number | undefined,
    maxBytes: number,
    message = "The file is too large to read.",
  ) {
    super(message);
    this.name = "PluginFileTooLargeError";
    this.sizeBytes = sizeBytes;
    this.maxBytes = maxBytes;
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
 * deleted file is an error holding a `PluginFileDeletedError`. With `maxBytes`, every read of the
 * hook, also the reload after a change on disk, carries the cap; a larger file is an error holding
 * a `PluginFileTooLargeError`. A new `maxBytes` shows `loading` until its read settles. A new load
 * aborts the one before it.
 */
export function useFileText(
  file: PluginFile,
  options?: { maxBytes?: number },
): PluginFileTextState {
  const state = useFileRead(file, "text", 0, options?.maxBytes);
  return state.status === "ready" ? { status: "ready", text: state.value as string } : state;
}

/**
 * The file's bytes, re-read when it changes on disk. Keeps the current bytes during a re-read. A
 * deleted file is an error holding a `PluginFileDeletedError`. `maxBytes` works as in
 * `useFileText`.
 */
export function useFileBytes(
  file: PluginFile,
  options?: { maxBytes?: number },
): PluginFileBytesState {
  const state = useFileRead(file, "bytes", 0, options?.maxBytes);
  return state.status === "ready" ? { status: "ready", bytes: state.value as Uint8Array } : state;
}

/**
 * A local URL of the file, replaced when it changes on disk. A deleted file is an error holding a
 * `PluginFileDeletedError`. Raising `refreshKey` reads the file again and makes a new URL, and the state is
 * `loading` until that read settles. `maxBytes` works as in `useFileText`.
 */
export function useFileUrl(
  file: PluginFile,
  options?: { refreshKey?: number; maxBytes?: number },
): PluginFileUrlState {
  const state = useFileRead(file, "url", options?.refreshKey ?? 0, options?.maxBytes);
  return state.status === "ready" ? { status: "ready", url: state.value as string } : state;
}

type FileRead = "text" | "bytes" | "url";
type FileReadState =
  | { status: "loading" }
  | { status: "ready"; value: string | Uint8Array }
  | { status: "error"; error: Error };

function useFileRead(
  file: PluginFile,
  read: FileRead,
  refreshKey = 0,
  maxBytes?: number,
): FileReadState {
  const [state, setState] = useState<{
    file: PluginFile;
    read: FileRead;
    refreshKey: number;
    maxBytes: number | undefined;
    state: FileReadState;
  }>(() => ({ file, read, refreshKey, maxBytes, state: { status: "loading" } }));
  // The key the last effect ran with; a different key on the next run is a refresh request.
  const lastRefreshKey = useRef(refreshKey);
  useEffect(() => {
    let generation = 0;
    let active = true;
    let controller: AbortController | null = null;
    let refresh = lastRefreshKey.current !== refreshKey;
    lastRefreshKey.current = refreshKey;
    const load = async () => {
      const current = ++generation;
      const refreshing = refresh;
      refresh = false;
      // A new load replaces the one before it, so that one stops reading.
      controller?.abort();
      const own = new AbortController();
      controller = own;
      let next: FileReadState;
      try {
        next = {
          status: "ready",
          value: await readFile(file, read, refreshing, { maxBytes, signal: own.signal }),
        };
      } catch (error) {
        // React Native's AbortSignal has no throwIfAborted(); an aborted read sets no state.
        if (own.signal.aborted) return;
        next = { status: "error", error: asError(error) };
      }
      if (active && current === generation) {
        setState({ file, read, refreshKey, maxBytes, state: next });
      }
    };
    void load();
    const unwatch = file.watch((event) => {
      if (event.type === "changed") {
        void load();
        return;
      }
      generation += 1;
      controller?.abort();
      setState({
        file,
        read,
        refreshKey,
        maxBytes,
        state: { status: "error", error: new PluginFileDeletedError() },
      });
    });
    return () => {
      active = false;
      controller?.abort();
      unwatch();
    };
  }, [file, read, refreshKey, maxBytes]);
  // A new refresh key or a new cap shows Loading until the read it asked for settles, so a retry or
  // a lifted cap never leaves the previous error or URL on screen.
  const current =
    state.file === file &&
    state.read === read &&
    state.refreshKey === refreshKey &&
    // Object.is: an invalid NaN cap must still reach the RangeError instead of staying on loading.
    Object.is(state.maxBytes, maxBytes);
  return current ? state.state : { status: "loading" };
}

function readFile(
  file: PluginFile,
  read: FileRead,
  refresh: boolean,
  options: { maxBytes?: number; signal: AbortSignal },
): Promise<string | Uint8Array> {
  if (read === "text") return file.readText(options);
  if (read === "bytes") return file.readBytes(options);
  return file.url(refresh ? { ...options, refresh: true } : options);
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
