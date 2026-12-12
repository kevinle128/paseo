// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
// Through t3code (MIT, see LICENSE.t3code), where it runs the Office engines. This port drops its schema library.
//
// A preview engine runs in a worker per open file, so no layout, recalculation or painting holds
// the window. These are the two ends of that worker's protocol: typed calls by method name, a key
// that lets a newer call replace a queued one, transferable payloads, and a worker that fails every
// pending call when it dies. A call that runs past its timeout fails alone: the worker stays up
// and its other calls keep their results.
//
// Neither end names a global (`self`, `Worker`), so the module loads on every platform. The caller
// passes the endpoint, and only a `.web.ts` file creates a real worker.

import { isPreviewError, PreviewError, type PreviewFailure } from "./preview-failure";

/** What one method takes and returns. */
export interface Method<Input, Output> {
  readonly input: Input;
  readonly output: Output;
}

/**
 * A worker's methods by name. Declared as a mapped constraint (`M extends Methods<M>`) so an
 * interface qualifies too; an index signature would accept only type aliases.
 */
export type Methods<M> = { readonly [K in keyof M]: Method<unknown, unknown> };

export const DEFAULT_CALL_TIMEOUT_MS = 30_000;

/** The timers an end uses for deadlines, so a test can fire them without waiting. */
export interface Scheduler {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const realScheduler: Scheduler = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

interface Request {
  readonly id: number;
  readonly method: string;
  readonly key?: string | undefined;
  readonly input: unknown;
}

/** Withdraws a call whose caller aborted it. */
interface Cancel {
  readonly cancel: number;
}

/**
 * The worker's acknowledgement of a cancel: the cancelled handler, if it ran, has settled, so the
 * next call can start without running beside it.
 */
interface Settled {
  readonly settled: number;
}

type Response =
  // `transferred` lists the objects the reply moved, so a reply nobody waits for can close them.
  | {
      readonly id: number;
      readonly ok: true;
      readonly value: unknown;
      readonly transferred: readonly Transferable[];
    }
  | ({
      readonly id: number;
      readonly ok: false;
      readonly superseded: boolean;
    } & PreviewFailure);

/** A value a method returns with the buffers to move to the caller rather than copy. */
export class Transfer<T> {
  constructor(
    readonly value: T,
    readonly transfer: readonly Transferable[],
  ) {}
}

/** A call that a newer call with the same key replaced before it ran. */
export class SupersededError extends Error {
  constructor(message = "Replaced by a newer call") {
    super(message);
    this.name = "SupersededError";
  }
}

/** A call made after the worker failed or was closed, or pending when that happened. */
export class WorkerClosedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkerClosedError";
  }
}

/** A call its caller aborted. */
export class CallAbortedError extends Error {
  constructor() {
    super("The call was aborted");
    this.name = "CallAbortedError";
  }
}

export interface CallOptions {
  /** A newer call with the same key replaces this one while it waits to run. */
  readonly key?: string;
  /** Buffers to move to the worker rather than copy, such as the file's bytes or a transferred canvas. */
  readonly transfer?: readonly Transferable[];
  /** Drops the reply and a call still queued; a call that has started sees its handler's signal abort. */
  readonly signal?: AbortSignal;
}

export interface WorkerClientOptions {
  /** How long one call may take before it fails alone. Defaults to 30 seconds. */
  readonly timeoutMs?: number;
  /**
   * How long the worker may take to settle a cancelled call before the window stops it. A worker
   * blocked in synchronous code never reads the cancel, so only the window can enforce this.
   * Defaults to 30 seconds.
   */
  readonly settleTimeoutMs?: number;
  readonly scheduler?: Scheduler;
}

/** What the window needs of a worker: a `Worker`, or any message port that can be closed. */
export type WorkerHandle = EventTarget & {
  postMessage(message: unknown, transfer: Transferable[]): void;
  terminate(): void;
  /** A browser `MessagePort` delivers nothing to `addEventListener` until it is started. */
  start?(): void;
};

/** What a worker needs of its global scope: `self` in a worker, or a message port. */
export type WorkerScope = EventTarget & {
  postMessage(message: unknown, transfer: Transferable[]): void;
  /** A browser `MessagePort` delivers nothing to `addEventListener` until it is started. */
  start?(): void;
};

/** A call waiting for its reply. */
interface Pending {
  readonly settle: (response: Response) => void;
  readonly reject: (error: Error) => void;
}

/** The window's end: calls the worker's methods. */
export function createWorkerClient<M extends Methods<M>>(
  worker: WorkerHandle,
  options: WorkerClientOptions = {},
) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
  const scheduler = options.scheduler ?? realScheduler;
  const settleTimeoutMs = options.settleTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
  const pending = new Map<number, Pending>();
  // Cancelled calls the worker has not yet acknowledged, with the deadline that stops it.
  const unsettled = new Map<number, unknown>();
  let nextId = 0;
  let failure: Error | undefined;

  // The whole worker failed (it crashed, sent garbage, or the window closed it).
  const fail = (error: Error) => {
    failure ??= error;
    const calls = [...pending.values()];
    pending.clear();
    for (const call of calls) call.reject(error);
    for (const timer of unsettled.values()) scheduler.clearTimeout(timer);
    unsettled.clear();
    worker.terminate();
  };

  worker.addEventListener("message", (event) => {
    const response = (event as MessageEvent<Response | Settled>).data;

    if ("settled" in response) {
      scheduler.clearTimeout(unsettled.get(response.settled));
      unsettled.delete(response.settled);
      return;
    }
    const call = pending.get(response.id);

    // A reply that crossed its call's cancel or timeout on the way: its bitmaps would hold their
    // memory until collected.
    if (!call) {
      if (response.ok) closeTransferred(response.transferred);
      return;
    }

    pending.delete(response.id);
    call.settle(response);
  });

  worker.addEventListener("error", (event) => {
    const message = (event as ErrorEvent).message;
    fail(message ? new WorkerClosedError(message) : new PreviewError("engineStopped"));
  });
  worker.addEventListener("messageerror", () => fail(new PreviewError("engineUnreadable")));
  worker.start?.();

  return {
    call<K extends keyof M & string>(
      method: K,
      input: M[K]["input"],
      callOptions: CallOptions = {},
    ): Promise<M[K]["output"]> {
      if (failure) return Promise.reject(failure);
      const { signal } = callOptions;
      if (signal?.aborted) return Promise.reject(new CallAbortedError());

      const id = ++nextId;

      return new Promise<M[K]["output"]>((resolve, reject) => {
        let timer: unknown;

        const finish = () => {
          scheduler.clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
          pending.delete(id);
        };
        // The worker runs one call at a time. If it does not acknowledge the cancel in time, it is
        // blocked in code that ignores the signal, so a later call would only time out too: stop
        // it, and the viewer starts a fresh worker.
        const withdraw = () => {
          if (failure) return;
          unsettled.set(
            id,
            scheduler.setTimeout(() => fail(new PreviewError("engineStopped")), settleTimeoutMs),
          );
          worker.postMessage({ cancel: id } satisfies Cancel, []);
        };
        function abort() {
          finish();
          reject(new CallAbortedError());
          withdraw();
        }

        // Only this call fails. The worker stays up, and a handler that honours its signal stops.
        timer = scheduler.setTimeout(() => {
          finish();
          reject(new PreviewError("timeout"));
          withdraw();
        }, timeoutMs);
        signal?.addEventListener("abort", abort, { once: true });

        pending.set(id, {
          settle: (response) => {
            finish();
            if (response.ok) {
              // SAFETY: the worker answers each id with the output of the method that id called.
              resolve(response.value as M[K]["output"]);
              return;
            }
            if (response.superseded) reject(new SupersededError(response.message));
            else if (response.code) reject(new PreviewError(response.code, optionalSize(response)));
            else reject(new Error(response.message));
          },
          reject: (error) => {
            finish();
            reject(error);
          },
        });
        try {
          worker.postMessage({ id, method, key: callOptions.key, input } satisfies Request, [
            ...(callOptions.transfer ?? []),
          ]);
        } catch (cause: unknown) {
          // The worker never received a call it could not clone, so there is nothing to cancel.
          finish();
          reject(cause instanceof Error ? cause : new Error(String(cause)));
        }
      });
    },
    /** Whether the worker stopped answering, so every call fails. */
    failed: () => failure !== undefined,
    /** Stops the worker, which frees its engine's memory, and fails every pending call. */
    close() {
      fail(new WorkerClosedError("The preview engine was closed"));
    },
  };
}

function optionalSize(response: PreviewFailure): { sizeBytes: number } | undefined {
  return response.sizeBytes === undefined ? undefined : { sizeBytes: response.sizeBytes };
}

/**
 * The worker's end: runs calls one at a time, in order, letting messages through between them. A
 * handler's signal aborts when its caller aborts or times out the call, and the next call waits
 * until that handler settles.
 */
export function serveWorker<M extends Methods<M>>(
  scope: WorkerScope,
  handlers: {
    readonly [K in keyof M]: (
      input: M[K]["input"],
      signal: AbortSignal,
    ) =>
      | M[K]["output"]
      | Transfer<M[K]["output"]>
      | Promise<M[K]["output"] | Transfer<M[K]["output"]>>;
  },
) {
  const queue: Request[] = [];
  let running = false;
  let current:
    | { readonly id: number; readonly controller: AbortController; cancelled: boolean }
    | undefined;

  const reply = (response: Response, transfer: readonly Transferable[] = []) =>
    scope.postMessage(response, [...transfer]);

  const acknowledge = (id: number) => scope.postMessage({ settled: id } satisfies Settled, []);

  const run = async () => {
    if (running) return;
    running = true;

    // Each call returns to the event loop before it leaves the queue, so calls that arrived
    // meanwhile can replace it.
    while (queue.length > 0) {
      await new Promise((resolve) => setTimeout(resolve));

      const request = queue.shift();
      if (!request) break;

      // SAFETY: `hasOwn` confirms the name is one of the handlers' own keys.
      const handler = Object.hasOwn(handlers, request.method)
        ? handlers[request.method as keyof M]
        : undefined;
      if (!handler) {
        reply({
          id: request.id,
          ok: false,
          superseded: false,
          message: `Unknown method ${request.method}`,
        });
        continue;
      }

      const controller = new AbortController();
      current = { id: request.id, controller, cancelled: false };

      // SAFETY: the client sends each method the input its `Methods` entry declares.
      const input = request.input as never;

      try {
        // The queue waits for a cancelled handler to settle, so the next call never runs beside it.
        const result = await handler(input, controller.signal);
        const transfer = result instanceof Transfer ? result.transfer : [];

        // The caller already settled a call it aborted, so nothing would take the reply or its
        // bitmaps.
        if (controller.signal.aborted) {
          closeTransferred(transfer);
        } else {
          reply(
            {
              id: request.id,
              ok: true,
              value: result instanceof Transfer ? result.value : result,
              transferred: transfer,
            },
            transfer,
          );
        }
      } catch (cause: unknown) {
        if (!controller.signal.aborted) {
          reply({
            id: request.id,
            ok: false,
            superseded: false,
            ...(isPreviewError(cause)
              ? {
                  code: cause.code,
                  message: cause.code,
                  sizeBytes: cause.sizeBytes,
                }
              : {
                  message: cause instanceof Error ? cause.message : String(cause),
                }),
          });
        }
      } finally {
        // Tell the window the cancelled handler is done, so it stops waiting to stop the worker.
        if (current?.cancelled) acknowledge(request.id);
        current = undefined;
      }
    }

    running = false;
  };

  scope.addEventListener("message", (event) => {
    const data = (event as MessageEvent<Request | Cancel>).data;

    // The caller already settled a cancelled call, so it gets no reply.
    if ("cancel" in data) {
      const queued = queue.findIndex((request) => request.id === data.cancel);
      if (queued !== -1) queue.splice(queued, 1);
      if (current?.id === data.cancel) {
        current.cancelled = true;
        current.controller.abort();
      } else {
        // Nothing of this call runs, so there is nothing to wait for.
        acknowledge(data.cancel);
      }
      return;
    }

    const key = data.key;
    const replaced = key === undefined ? -1 : queue.findIndex((request) => request.key === key);
    if (replaced !== -1) {
      const [old] = queue.splice(replaced, 1);
      if (old) {
        reply({
          id: old.id,
          ok: false,
          superseded: true,
          message: "Replaced by a newer call",
        });
      }
    }

    queue.push(data);
    void run();
  });
  scope.start?.();
}

/**
 * Frees the objects that were moved for a reply nobody takes. An ImageBitmap, VideoFrame or
 * message port holds its memory until it is closed; a buffer needs nothing.
 */
function closeTransferred(transfer: readonly Transferable[]) {
  for (const item of transfer) {
    const close = (item as { close?: unknown }).close;
    if (typeof close === "function") close.call(item);
  }
}
