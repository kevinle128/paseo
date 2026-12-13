import {
  PluginFileConflictError,
  PluginFileDeletedError,
  PluginFileTooLargeError,
} from "@getpaseo/plugin/client";
import type { FileWriteResult } from "@getpaseo/protocol/messages";
import type {
  FileContents,
  FileKind,
  FileObservation,
  FileRangeContents,
  FileSession,
  FileTarget,
} from "./handle";

interface StoredFile {
  bytes: Uint8Array;
  revision: number;
  mimeType: string;
  kind: FileKind;
}

/**
 * A file session over an in-memory disk, for tests. A write delivers its own observation before
 * it resolves, the order the daemon's watcher can produce.
 */
export class InMemoryFileSession implements FileSession {
  readonly createdUrls: string[] = [];
  readonly releasedUrls: string[] = [];
  readonly writes: string[] = [];
  /** One entry per `read`, with the options it was called with. */
  readonly reads: Array<{ maxBytes?: number; signal?: AbortSignal; defaultTimeout?: boolean }> = [];
  /** The `createUrl` calls that wait for `holdCreateUrl` now. */
  createUrlWaiting = 0;
  private createUrlGate: Promise<void> | null = null;
  private readonly files = new Map<string, StoredFile>();
  private readonly observers = new Set<{
    path: string;
    onObservation: (observation: FileObservation) => void;
  }>();
  private revision = 0;
  private urlCount = 0;
  private nextWriteError: string | null = null;
  private nextReadError: string | null = null;
  private nextRangeReadError: string | null = null;
  private nextReadGate: Promise<void> | null = null;

  /** The next write reports this error instead of writing. */
  failNextWrite(error: string): void {
    this.nextWriteError = error;
  }

  /** The next read rejects with this error instead of returning the file. */
  failNextRead(error: string): void {
    this.nextReadError = error;
  }

  /** The next range read rejects with this error. `failNextRead` acts on whole reads only. */
  failNextRangeRead(error: string): void {
    this.nextRangeReadError = error;
  }

  /** Holds the next read until the returned function is called. */
  deferNextRead(): () => void {
    let release!: () => void;
    this.nextReadGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return release;
  }

  /**
   * Writes the file as another program would. `silent` stores it without telling observers, as a
   * write the watcher has not reported yet; `announce` tells them.
   */
  put(
    path: string,
    content: string | Uint8Array,
    options: { silent?: boolean; mimeType?: string; kind?: FileKind } = {},
  ): void {
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
    this.files.set(path, {
      bytes,
      revision: ++this.revision,
      mimeType: options.mimeType ?? "text/plain",
      kind: options.kind ?? "text",
    });
    if (!options.silent) this.notify(path);
  }

  /** Tells observers about the stored version of the file. */
  announce(path: string): void {
    this.notify(path);
  }

  /** Holds `createUrl` until the returned function is called. */
  holdCreateUrl(): () => void {
    let release!: () => void;
    this.createUrlGate = new Promise<void>((resolve) => {
      release = () => {
        this.createUrlGate = null;
        resolve();
      };
    });
    return release;
  }

  remove(path: string): void {
    this.files.delete(path);
    this.notify(path);
  }

  text(path: string): string | null {
    const file = this.files.get(path);
    return file ? new TextDecoder("utf-8", { ignoreBOM: true }).decode(file.bytes) : null;
  }

  observerCount(): number {
    return this.observers.size;
  }

  async observe(target: FileTarget, onObservation: (observation: FileObservation) => void) {
    const observer = { path: target.path, onObservation };
    this.observers.add(observer);
    return {
      initial: this.observation(target.path),
      unsubscribe: () => {
        this.observers.delete(observer);
      },
    };
  }

  async read(
    target: FileTarget,
    options: { maxBytes?: number; signal?: AbortSignal; defaultTimeout?: boolean } = {},
  ): Promise<FileContents> {
    this.reads.push({ ...options });
    // Only on entry: a daemon read that has started cannot be stopped by this fake either.
    if (options.signal?.aborted) throw abortReason(options.signal);
    const gate = this.nextReadGate;
    this.nextReadGate = null;
    if (this.nextReadError) {
      const error = this.nextReadError;
      this.nextReadError = null;
      throw new Error(error);
    }
    if (gate) await gate;
    // Looked up after the hold, so a file stored while the read waits is the one it returns.
    const file = this.files.get(target.path);
    if (!file) throw new Error("File not found");
    const { maxBytes } = options;
    if (maxBytes !== undefined && maxBytes !== Infinity && file.bytes.length > maxBytes) {
      throw new PluginFileTooLargeError(file.bytes.length, maxBytes);
    }
    return { bytes: file.bytes.slice(), ...version(file) };
  }

  async readRange(input: {
    target: FileTarget;
    offset: number;
    length: number;
    expectedRevision?: string;
    signal?: AbortSignal;
  }): Promise<FileRangeContents> {
    input.signal?.throwIfAborted();
    if (this.nextRangeReadError) {
      const error = this.nextRangeReadError;
      this.nextRangeReadError = null;
      throw new Error(error);
    }
    const file = this.files.get(input.target.path);
    if (!file) throw new PluginFileDeletedError();
    const current = version(file);
    if (input.expectedRevision !== undefined && input.expectedRevision !== current.revision) {
      throw new PluginFileConflictError();
    }
    return {
      bytes: file.bytes.slice(input.offset, input.offset + input.length),
      ...current,
    };
  }

  async write(input: {
    target: FileTarget;
    content: string | Uint8Array;
    expectedModifiedAt: string;
    expectedRevision?: string;
  }): Promise<FileWriteResult> {
    if (this.nextWriteError) {
      const error = this.nextWriteError;
      this.nextWriteError = null;
      return { status: "error", error };
    }
    const file = this.files.get(input.target.path);
    if (!file) {
      return {
        status: "conflict",
        version: { status: "missing", cwd: "/", path: input.target.path },
      };
    }
    if (input.expectedRevision !== String(file.revision)) {
      return {
        status: "conflict",
        version: { status: "ready", cwd: "/", path: input.target.path, ...version(file) },
      };
    }
    this.writes.push(
      typeof input.content === "string" ? input.content : `bytes:${input.content.length}`,
    );
    this.put(input.target.path, input.content, { mimeType: file.mimeType, kind: file.kind });
    const written = this.files.get(input.target.path)!;
    return { status: "written", ...version(written) };
  }

  async createUrl() {
    const gate = this.createUrlGate;
    if (gate) {
      this.createUrlWaiting += 1;
      try {
        await gate;
      } finally {
        this.createUrlWaiting -= 1;
      }
    }
    const url = `blob:test/${++this.urlCount}`;
    this.createdUrls.push(url);
    return { url, release: () => this.releasedUrls.push(url) };
  }

  private observation(path: string): FileObservation {
    const file = this.files.get(path);
    if (!file) return { status: "missing", cwd: "/", path };
    return { status: "ready", kind: file.kind, mimeType: file.mimeType, ...version(file) };
  }

  private notify(path: string): void {
    const observation = this.observation(path);
    for (const observer of this.observers) {
      if (observer.path === path) observer.onObservation(observation);
    }
  }
}

function abortReason(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

function version(file: StoredFile) {
  return {
    size: file.bytes.length,
    modifiedAt: new Date(file.revision * 1000).toISOString(),
    revision: String(file.revision),
  };
}
