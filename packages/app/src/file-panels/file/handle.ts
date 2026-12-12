import {
  PluginFileConflictError,
  PluginFileDeletedError,
  PluginFileTooLargeError,
  type PluginFile,
  type PluginFileEvent,
  type PluginFileRange,
  type PluginFileReadOptions,
  type PluginFileReadRangeOptions,
  type PluginFileUrlOptions,
  type PluginFileWriteOptions,
} from "@getpaseo/plugin/client";
import type { FileVersion, FileWriteResult } from "@getpaseo/protocol/messages";
import { decodeUtf8 } from "@/utils/decode-utf8";

export interface FileTarget {
  cwd: string;
  path: string;
}

export type FileKind = "text" | "image" | "binary";

/** A version the session has classified, so a panel can be chosen before the file is read. */
export interface FileStat {
  status: "ready";
  size: number;
  modifiedAt: string;
  revision?: string;
  kind: FileKind;
  mimeType: string;
}

export type FileObservation =
  | FileStat
  | Extract<FileVersion, { status: "missing" }>
  | Extract<FileVersion, { status: "error" }>;

export interface FileContents {
  bytes: Uint8Array;
  size: number;
  modifiedAt: string;
  revision?: string;
}

export interface FileRangeContents {
  bytes: Uint8Array;
  /** Size of the whole file when the range was read. */
  size: number;
  modifiedAt: string;
  revision: string;
}

/** What a handle needs from the host. The daemon implementation lives in `./daemon-session`. */
export interface FileSession {
  observe(
    target: FileTarget,
    onObservation: (observation: FileObservation) => void,
  ): Promise<{ initial: FileObservation; unsubscribe(): void }>;
  /**
   * The whole file. A finite `maxBytes` rejects with `PluginFileTooLargeError` for a larger file;
   * `Infinity` lifts the cap. Any `maxBytes` also lifts the request time limit, unless
   * `defaultTimeout` keeps it (the handle's own deletion check has no signal to end a stalled
   * read). Aborting `signal` rejects and discards the bytes.
   */
  read(
    target: FileTarget,
    options?: { maxBytes?: number; signal?: AbortSignal; defaultTimeout?: boolean },
  ): Promise<FileContents>;
  /**
   * Up to `length` bytes at `offset`, 1 to 4 MiB. Rejects with `PluginFileConflictError` when
   * `expectedRevision` no longer matches the file, and `PluginFileDeletedError` when it is gone.
   * Aborting `signal` rejects and discards the bytes.
   */
  readRange(input: {
    target: FileTarget;
    offset: number;
    length: number;
    expectedRevision?: string;
    signal?: AbortSignal;
  }): Promise<FileRangeContents>;
  write(input: {
    target: FileTarget;
    content: string | Uint8Array;
    expectedModifiedAt: string;
    expectedRevision?: string;
  }): Promise<FileWriteResult>;
  createUrl(input: { target: FileTarget; bytes: Uint8Array; mimeType: string }): Promise<{
    url: string;
    release(): void;
  }>;
}

export type FileHandleSnapshot =
  | { status: "loading" }
  | FileStat
  | { status: "missing" }
  | { status: "error"; error: string };

interface Version {
  size: number;
  modifiedAt: string;
  revision?: string;
}

/**
 * One file tab target's file: its stat for choosing a panel, and the `PluginFile` every panel
 * reads and writes through.
 *
 * The handle remembers the version it last read or wrote, and writes only over that version.
 * Changes on disk reach `watch` listeners once per version; versions this handle read or wrote
 * itself do not. Reads wait for this handle's writes, so a panel that mounts while another flushes
 * reads the flushed file. Writes run one at a time, and wait while the tab holds them.
 *
 * Once the file has a stat, the snapshot keeps it: the mounted panel keeps what it shows, and
 * learns about a deletion from `watch`. A deletion is reported only after a read confirms it, so a
 * program that removes the file and writes it back does not look like one.
 */
export class FileHandle {
  readonly file: PluginFile;
  private readonly listeners = new Set<() => void>();
  private readonly watchers = new Set<(event: PluginFileEvent) => void>();
  private snapshot: FileHandleSnapshot = { status: "loading" };
  private stat: FileStat | null = null;
  private latest: FileObservation | null = null;
  private base: Version | null = null;
  /** Versions this handle has read, written, or told watchers about. */
  private readonly seen = new Set<string>();
  private deleted = false;
  private confirmingDeletion = false;
  private hasBom = false;
  private writes: Promise<unknown> = Promise.resolve();
  private writing = 0;
  private holds = 0;
  private releaseHold: (() => void) | null = null;
  private held: Promise<void> | null = null;
  private observing: { generation: number; unsubscribe: (() => void) | null } | null = null;
  private generation = 0;
  private currentUrl: {
    key: string;
    size: number;
    url: string;
    release: () => void;
  } | null = null;
  private disposed = false;
  private urlRequest = 0;
  /** The newest request that has published its URL. */
  private publishedUrlRequest = 0;
  /**
   * The request running now, with the version and cap it started on. A request with a signal is
   * not joinable: one caller's abort must never reject another caller.
   */
  private pendingUrl: {
    key: string | null;
    url: Promise<string>;
    maxBytes: number | undefined;
    joinable: boolean;
  } | null = null;
  /**
   * The newest request's public answer, kept after it settles for older requests that finish
   * later. It fulfills only when that request's URL, or the one it answered with, is published.
   */
  private latestUrl: Promise<string> | null = null;

  constructor(
    private readonly session: FileSession,
    private readonly target: FileTarget,
    absolutePath: string,
  ) {
    const stat = () => this.stat;
    const name = absolutePath.split(/[\\/]/).pop() ?? "";
    const dot = name.lastIndexOf(".");
    this.file = {
      path: absolutePath,
      name,
      extension: dot < 0 ? "" : name.slice(dot + 1).toLowerCase(),
      get size() {
        return stat()?.size ?? 0;
      },
      get modifiedAt() {
        return stat()?.modifiedAt ?? "";
      },
      get mimeType() {
        return stat()?.mimeType ?? "application/octet-stream";
      },
      readText: (options) => this.readText(options),
      readBytes: (options) => this.readBytes(options),
      readRange: (offset, length, options) => this.readRange(offset, length, options),
      url: (options) => this.url(options),
      writeText: (text, options) => this.writeText(text, options),
      writeBytes: (bytes, options) => this.write(bytes, options),
      watch: (listener) => {
        this.watchers.add(listener);
        return () => this.watchers.delete(listener);
      },
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): FileHandleSnapshot => this.snapshot;

  /** Observes the file while the tab is on screen. Coming back reports what changed meanwhile. */
  setObserving(observing: boolean): void {
    if (this.disposed || observing === (this.observing !== null)) return;
    if (!observing) {
      this.stopObserving();
      return;
    }
    const generation = ++this.generation;
    this.observing = { generation, unsubscribe: null };
    void this.observe(generation);
  }

  private async observe(generation: number): Promise<void> {
    let subscription: Awaited<ReturnType<FileSession["observe"]>>;
    try {
      subscription = await this.session.observe(this.target, (observation) => {
        if (this.observing?.generation === generation) this.receive(observation);
      });
    } catch (error) {
      if (this.observing?.generation !== generation) return;
      this.observing = null;
      this.setSnapshot({ status: "error", error: errorMessage(error) });
      return;
    }
    if (this.observing?.generation !== generation) {
      subscription.unsubscribe();
      return;
    }
    this.observing.unsubscribe = subscription.unsubscribe;
    this.receive(subscription.initial);
  }

  /** Observes again after a failure. */
  retry = (): void => {
    this.stopObserving();
    this.setObserving(true);
  };

  /**
   * Holds this file's writes while the tab asks whether to discard unsaved changes. The returned
   * function lets them run; closing the tab disposes the handle, which drops them.
   */
  holdWrites = (): (() => void) => {
    this.holds += 1;
    if (this.holds === 1) {
      this.held = new Promise((resolve) => {
        this.releaseHold = resolve;
      });
    }
    let resumed = false;
    return () => {
      if (resumed) return;
      resumed = true;
      this.holds -= 1;
      if (this.holds > 0) return;
      this.releaseHold?.();
      this.releaseHold = null;
      this.held = null;
    };
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopObserving();
    this.currentUrl?.release();
    this.currentUrl = null;
    this.releaseHold?.();
    this.listeners.clear();
    this.watchers.clear();
  }

  private stopObserving(): void {
    this.observing?.unsubscribe?.();
    this.observing = null;
  }

  private receive(observation: FileObservation): void {
    if (this.disposed) return;
    this.latest = observation;
    if (observation.status === "ready") {
      this.stat = observation;
      if (!this.base) this.adopt(observation);
      this.setSnapshot(observation);
    } else if (!this.stat) {
      this.setSnapshot(
        observation.status === "missing"
          ? { status: "missing" }
          : { status: "error", error: observation.error },
      );
    }
    this.notifyChange(observation);
  }

  /** Tells watchers about a disk version this handle did not read or write itself. */
  private notifyChange(observation: FileObservation): void {
    if (this.writing > 0 || observation.status === "error") return;
    if (observation.status === "missing") {
      if (!this.deleted) void this.confirmDeletion();
      return;
    }
    this.notifyVersion(observation);
  }

  private notifyVersion(version: Version): void {
    const key = versionKey(version);
    const restored = this.deleted;
    this.deleted = false;
    if (this.seen.has(key) && !restored) return;
    this.seen.add(key);
    this.emit({ type: "changed" });
  }

  private async confirmDeletion(): Promise<void> {
    if (this.confirmingDeletion) return;
    this.confirmingDeletion = true;
    let contents: FileContents | null = null;
    let exists = false;
    try {
      // One byte of cap: the read only has to learn whether the file exists, and a file of any
      // size must not be held whole for that. The default time limit stays, because this read has
      // no signal and `confirmingDeletion` must end even when a connected host stalls.
      contents = await this.session.read(this.target, { maxBytes: 1, defaultTimeout: true });
    } catch (error) {
      // A file past the cap exists. Any other failure is the confirmation.
      exists = error instanceof PluginFileTooLargeError;
    } finally {
      this.confirmingDeletion = false;
    }
    if (this.disposed || this.writing > 0 || this.deleted) return;
    // The observation of the file's new version reaches `notifyChange` by itself.
    if (exists) return;
    if (contents) {
      this.notifyVersion(contents);
      return;
    }
    if (this.latest?.status !== "missing") return;
    this.deleted = true;
    this.emit({ type: "deleted" });
  }

  private emit(event: PluginFileEvent): void {
    for (const watcher of this.watchers) watcher(event);
  }

  /**
   * `maxBytes` is `undefined`, `Infinity` or a positive safe integer: the wire carries only a
   * positive integer. Runs before any cache or pending-request answer, so no request is made.
   */
  private checkReadOptions(options: PluginFileReadOptions | undefined): void {
    const maxBytes = options?.maxBytes;
    if (
      maxBytes !== undefined &&
      maxBytes !== Infinity &&
      !(Number.isSafeInteger(maxBytes) && maxBytes > 0)
    ) {
      throw new RangeError("maxBytes must be a positive integer or Infinity.");
    }
    // React Native's AbortSignal has no throwIfAborted().
    if (options?.signal?.aborted) throw abortReason(options.signal);
  }

  private async readContents(options?: PluginFileReadOptions): Promise<FileContents> {
    this.checkReadOptions(options);
    this.assertOpen();
    await this.writes;
    const { maxBytes, signal } = options ?? {};
    if (signal?.aborted) throw abortReason(signal);
    if (maxBytes !== undefined && maxBytes !== Infinity && this.stat && this.stat.size > maxBytes) {
      throw new PluginFileTooLargeError(this.stat.size, maxBytes);
    }
    const contents = await this.session.read(this.target, { maxBytes, signal });
    this.assertOpen();
    // The caller will not show these bytes, so their version must not count as seen.
    if (signal?.aborted) throw abortReason(signal);
    this.adopt(contents);
    return contents;
  }

  private async readText(options?: PluginFileReadOptions): Promise<string> {
    const { bytes } = await this.readContents(options);
    this.hasBom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    return decodeUtf8(bytes);
  }

  private async readBytes(options?: PluginFileReadOptions): Promise<Uint8Array> {
    return (await this.readContents(options)).bytes;
  }

  /** Does not adopt the version: a range is not the whole file, so it must not permit a write. */
  private async readRange(
    offset: number,
    length: number,
    options?: PluginFileReadRangeOptions,
  ): Promise<PluginFileRange> {
    this.assertOpen();
    await this.writes;
    const { bytes, size, revision } = await this.session.readRange({
      target: this.target,
      offset,
      length,
      expectedRevision: options?.expectedRevision,
      signal: options?.signal,
    });
    this.assertOpen();
    return { bytes, size, revision };
  }

  private url(options?: PluginFileUrlOptions): Promise<string> {
    try {
      this.checkReadOptions(options);
    } catch (error) {
      return Promise.reject(error);
    }
    const current = this.currentUrl;
    const stat = this.stat;
    const maxBytes = options?.maxBytes;
    const pending = this.pendingUrl;
    // A request for this version is still running and will publish over the current URL, so
    // answering with the current one would hand out a URL that is about to be released. Only a
    // call with the same cap and no signal may share that request.
    if (!options?.refresh && pending && stat && pending.key === versionKey(stat)) {
      if (pending.joinable && !options?.signal && pending.maxBytes === maxBytes) return pending.url;
      return this.createUrl(options);
    }
    if (!options?.refresh && current && stat && current.key === versionKey(stat)) {
      if (maxBytes !== undefined && maxBytes !== Infinity && stat.size > maxBytes) {
        return Promise.reject(new PluginFileTooLargeError(stat.size, maxBytes));
      }
      return Promise.resolve(current.url);
    }
    return this.createUrl(options);
  }

  /**
   * Only the newest request publishes its URL. An older request that finishes later releases its
   * own URL and answers with the newest request's, so it can never release a newer one.
   */
  private createUrl(options?: PluginFileUrlOptions): Promise<string> {
    const request = ++this.urlRequest;
    const result = this.makeUrl(request, options);
    // Promise adoption between the checks in makeUrl and here leaves microtask turns in which a
    // dispose can release the URL or this caller can abort, so both are checked again as the
    // public promise settles. A new URL is published only after these checks, in the same turn,
    // so an aborted caller never releases the URL a preview still shows.
    const url = result.then((answer) => this.settleUrl(request, answer, options));
    const pending = {
      key: this.stat ? versionKey(this.stat) : null,
      url,
      maxBytes: options?.maxBytes,
      joinable: !options?.signal,
    };
    this.pendingUrl = pending;
    this.latestUrl = url;
    const settle = () => {
      if (this.pendingUrl === pending) this.pendingUrl = null;
    };
    url.then(settle, settle);
    return url;
  }

  private settleUrl(request: number, answer: UrlAnswer, options?: PluginFileUrlOptions): string {
    const signal = options?.signal;
    if (!("own" in answer)) {
      this.assertOpen();
      if (signal?.aborted) throw abortReason(signal);
      // A later request may have published, and released the borrowed URL, while this answer
      // settled: only the URL that is published now is live.
      const published = this.currentUrl;
      if (!published) throw new Error("The file tab was closed.");
      assertWithinCap(published.size, options?.maxBytes);
      return published.url;
    }
    const { own } = answer;
    if (this.disposed) {
      own.created.release();
      throw new Error("The file tab was closed.");
    }
    if (signal?.aborted) {
      own.created.release();
      throw abortReason(signal);
    }
    if (request > this.publishedUrlRequest) return this.publishUrl(request, own).url;
    // A newer request published while this one settled: answer with its URL.
    own.created.release();
    const published = this.currentUrl;
    if (!published) throw new Error("The file tab was closed.");
    assertWithinCap(published.size, options?.maxBytes);
    return published.url;
  }

  private async makeUrl(request: number, options?: PluginFileUrlOptions): Promise<UrlAnswer> {
    const contents = await this.readContents(options);
    const key = versionKey(contents);
    const created = await this.session.createUrl({
      target: this.target,
      bytes: contents.bytes,
      mimeType: this.file.mimeType,
    });
    if (this.disposed) {
      created.release();
      throw new Error("The file tab was closed.");
    }
    // The caller is gone: its URL is released, never published or kept as the current one.
    if (options?.signal?.aborted) {
      created.release();
      throw abortReason(options.signal);
    }
    const own = { key, size: contents.bytes.byteLength, created };
    if (request !== this.urlRequest && this.latestUrl) {
      return this.answerWithNewerRequest(request, own, this.latestUrl, options);
    }
    return { own };
  }

  /**
   * A newer request replaced this one. Its URL answers this caller when it succeeds and fits this
   * caller's cap. When it fails, for its own caller's abort or cap, this caller must not inherit
   * that error: its own URL is published instead, unless a newer URL was published meanwhile.
   * This caller's abort still ends the wait and releases its own URL.
   */
  private async answerWithNewerRequest(
    request: number,
    own: OwnUrl,
    newer: Promise<string>,
    options?: PluginFileUrlOptions,
  ): Promise<UrlAnswer> {
    const signal = options?.signal;
    try {
      await abortable(newer, signal);
    } catch {
      if (signal?.aborted) {
        own.created.release();
        throw abortReason(signal);
      }
      if (this.disposed) {
        own.created.release();
        throw new Error("The file tab was closed.");
      }
      if (request > this.publishedUrlRequest) return { own };
      own.created.release();
      const published = this.currentUrl;
      if (!published) throw new Error("The file tab was closed.");
      assertWithinCap(published.size, options?.maxBytes);
      return { url: published.url, size: published.size };
    }
    own.created.release();
    if (signal?.aborted) throw abortReason(signal);
    // The newer caller may have closed the tab, or a later request replaced the newer URL, before
    // this continuation ran: only the URL that is still published is live.
    if (this.disposed) throw new Error("The file tab was closed.");
    const published = this.currentUrl;
    if (!published) throw new Error("The file tab was closed.");
    // No await between these checks and the handoff, so a dispose cannot release the URL in between.
    assertWithinCap(published.size, options?.maxBytes);
    return { url: published.url, size: published.size };
  }

  private publishUrl(request: number, own: OwnUrl): PublishedUrl {
    this.publishedUrlRequest = request;
    this.currentUrl?.release();
    this.currentUrl = {
      key: own.key,
      size: own.size,
      url: own.created.url,
      release: own.created.release,
    };
    return { url: own.created.url, size: own.size };
  }

  private writeText(text: string, options?: PluginFileWriteOptions): Promise<void> {
    return this.write(this.hasBom ? `﻿${text}` : text, options);
  }

  private write(content: string | Uint8Array, options?: PluginFileWriteOptions): Promise<void> {
    const write = this.writes.then(() => this.performWrite(content, options?.force === true));
    this.writes = write.catch(() => undefined);
    return write;
  }

  private async performWrite(content: string | Uint8Array, force: boolean): Promise<void> {
    this.assertOpen();
    if (this.held) await this.held;
    this.assertOpen();
    this.writing += 1;
    try {
      let expected = force ? (this.stat ?? this.base) : this.base;
      for (let attempt = 0; ; attempt += 1) {
        if (!expected) throw new PluginFileConflictError();
        const result = await this.session.write({
          target: this.target,
          content,
          expectedModifiedAt: expected.modifiedAt,
          expectedRevision: expected.revision,
        });
        if (result.status === "written") {
          this.adopt(result);
          return;
        }
        if (result.status === "error") throw new Error(result.error);
        const disk = result.version;
        if (force && attempt === 0 && disk.status === "ready") {
          expected = disk;
          continue;
        }
        if (disk.status === "missing") throw new PluginFileDeletedError();
        throw new PluginFileConflictError();
      }
    } finally {
      this.writing -= 1;
      // Observations that arrived during the write may be its own version, so they wait for it.
      if (this.latest && !this.disposed) this.notifyChange(this.latest);
    }
  }

  /** Records a version this handle read or wrote, so its observation does not notify. */
  private adopt(version: Version): void {
    this.base = { size: version.size, modifiedAt: version.modifiedAt, revision: version.revision };
    this.seen.add(versionKey(version));
    if (this.stat && versionKey(this.stat) !== versionKey(version)) {
      this.stat = { ...this.stat, ...this.base };
      this.setSnapshot(this.stat);
    }
  }

  private assertOpen(): void {
    if (this.disposed) throw new Error("The file tab was closed.");
  }

  private setSnapshot(snapshot: FileHandleSnapshot): void {
    if (sameSnapshot(this.snapshot, snapshot)) return;
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener();
  }
}

interface PublishedUrl {
  url: string;
  /** Bytes behind the URL, so a caller that joins another request can check its own cap. */
  size: number;
}

/** Either a published URL, or this request's own URL that settleUrl still has to publish. */
type UrlAnswer = PublishedUrl | { own: OwnUrl };

interface OwnUrl {
  key: string;
  size: number;
  created: { url: string; release(): void };
}

function assertWithinCap(size: number, maxBytes: number | undefined): void {
  if (maxBytes !== undefined && maxBytes !== Infinity && size > maxBytes) {
    throw new PluginFileTooLargeError(size, maxBytes);
  }
}

/** Settles with `promise`, or rejects as soon as `signal` aborts. */
async function abortable<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) throw abortReason(signal);
  let onAbort = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  aborted.catch(() => {});
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

function abortReason(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

function versionKey(version: Version): string {
  return version.revision ?? `${version.size}:${version.modifiedAt}`;
}

function sameSnapshot(current: FileHandleSnapshot, next: FileHandleSnapshot): boolean {
  if (current.status !== next.status) return false;
  if (current.status === "ready" && next.status === "ready") {
    return (
      versionKey(current) === versionKey(next) &&
      current.kind === next.kind &&
      current.mimeType === next.mimeType
    );
  }
  if (current.status === "error" && next.status === "error") return current.error === next.error;
  return true;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
