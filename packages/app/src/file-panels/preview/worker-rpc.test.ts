import { afterEach, describe, expect, it } from "vitest";
import { PreviewError } from "./preview-failure";
import {
  CallAbortedError,
  createWorkerClient,
  serveWorker,
  SupersededError,
  Transfer,
  WorkerClosedError,
  type Scheduler,
  type WorkerScope,
} from "./worker-rpc";

// The two ends talk over a real MessageChannel, the same structured-clone transport a Worker uses.
// A MessagePort stands in for an ImageBitmap: it is a transferable that must be closed, and its
// peer observes the close.

interface Methods {
  echo: { input: string; output: string };
  block: { input: undefined; output: string };
  hang: { input: undefined; output: string };
  fail: { input: undefined; output: never };
  sendPort: { input: undefined; output: string };
  returnPort: { input: undefined; output: MessagePort };
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const ports: MessagePort[] = [];
afterEach(() => {
  for (const port of ports.splice(0)) port.close();
});

function channel() {
  const { port1, port2 } = new MessageChannel();
  ports.push(port1, port2);
  return { port1, port2 };
}

/** A port pair where the test holds the peer, and watches for the peer's close. */
function watchedPort() {
  const { port1, port2 } = channel();
  const closed = deferred();
  port2.addEventListener("close", () => closed.resolve());
  port2.start();
  return { transferred: port1, closed: closed.promise };
}

/** Timers that fire only when the test says so, so a deadline never depends on elapsed time. */
class ManualScheduler implements Scheduler {
  private readonly timers = new Map<number, () => void>();
  private nextHandle = 0;
  private readonly armed = deferred();

  /** Resolves once a timer is set, which a test awaits before firing it. */
  whenArmed() {
    return this.armed.promise;
  }

  setTimeout(callback: () => void) {
    this.armed.resolve();
    const handle = ++this.nextHandle;
    this.timers.set(handle, callback);
    return handle;
  }

  clearTimeout(handle: unknown) {
    this.timers.delete(handle as number);
  }

  get pending() {
    return this.timers.size;
  }

  fireAll() {
    const due = [...this.timers.values()];
    this.timers.clear();
    for (const callback of due) callback();
  }
}

function connect(
  handlers: Parameters<typeof serveWorker<Methods>>[1],
  options: {
    scheduler?: Scheduler;
    holdReplies?: boolean;
  } = {},
) {
  const { port1, port2 } = channel();
  const held: (() => void)[] = [];
  const replyHeld = deferred();
  const scope: WorkerScope = options.holdReplies
    ? {
        addEventListener: port2.addEventListener.bind(port2),
        removeEventListener: port2.removeEventListener.bind(port2),
        dispatchEvent: port2.dispatchEvent.bind(port2),
        postMessage: (message, transfer) => {
          held.push(() => port2.postMessage(message, transfer));
          replyHeld.resolve();
        },
      }
    : port2;
  // Counts what the worker receives, so a test can wait until a call has reached it.
  const waiting: { count: number; ready: () => void }[] = [];
  let received = 0;
  port2.addEventListener("message", () => {
    received += 1;
    for (const waiter of waiting) if (received >= waiter.count) waiter.ready();
  });
  serveWorker<Methods>(scope, handlers);
  const worker = Object.assign(port1, { terminate: () => port1.close() });
  const client = createWorkerClient<Methods>(worker, {
    scheduler: options.scheduler,
  });
  return {
    client,
    replyHeld: replyHeld.promise,
    /** Resolves once the worker has received this many messages (calls and cancels). */
    workerReceived: (count: number) =>
      new Promise<void>((ready) => {
        waiting.push({ count, ready });
        if (received >= count) ready();
      }),
    flushReplies: () => held.splice(0).forEach((send) => send()),
  };
}

const baseHandlers = {
  echo: (input: string) => input,
  block: () => "unreachable",
  hang: (_: undefined, signal: AbortSignal) =>
    new Promise<string>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("aborted")), {
        once: true,
      });
    }),
  fail: () => {
    throw new PreviewError("documentTooLarge", { sizeBytes: 90 });
  },
  sendPort: () => "unreachable",
  returnPort: () => {
    throw new Error("unreachable");
  },
};

describe("worker rpc", () => {
  it("returns a method's value and fails a call with the error code the worker threw", async () => {
    const { client } = connect(baseHandlers);

    await expect(client.call("echo", "hello")).resolves.toBe("hello");

    const error = await client.call("fail", undefined).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(PreviewError);
    expect(error).toMatchObject({ code: "documentTooLarge", sizeBytes: 90 });
  });

  it("rejects a call to a method the worker does not have", async () => {
    const { client } = connect(baseHandlers);

    await expect(
      (client.call as (method: string, input: undefined) => Promise<unknown>)("missing", undefined),
    ).rejects.toThrow("Unknown method missing");
  });

  it("latest wins: replaces a queued call with a newer call of the same key", async () => {
    const gate = deferred();
    const started = deferred();
    const ran: string[] = [];
    const { client } = connect({
      ...baseHandlers,
      block: async () => {
        started.resolve();
        await gate.promise;
        return "released";
      },
      echo: (input) => {
        ran.push(input);
        return input;
      },
    });

    const running = client.call("block", undefined);
    await started.promise;
    const older = client.call("echo", "older", { key: "sheet-1" });
    const newer = client.call("echo", "newer", { key: "sheet-1" });
    const unrelated = client.call("echo", "other", { key: "sheet-2" });
    const olderOutcome = older.catch((cause: unknown) => cause);
    gate.resolve();

    expect(await olderOutcome).toBeInstanceOf(SupersededError);
    expect(await newer).toBe("newer");
    expect(await unrelated).toBe("other");
    expect(await running).toBe("released");
    expect(ran).toEqual(["newer", "other"]);
  });

  it("latest wins: does not replace a call that already runs", async () => {
    const gate = deferred();
    const started = deferred();
    const { client } = connect({
      ...baseHandlers,
      echo: async (input) => {
        started.resolve();
        await gate.promise;
        return input;
      },
    });

    const first = client.call("echo", "first", { key: "k" });
    await started.promise;
    const second = client.call("echo", "second", { key: "k" });
    gate.resolve();

    expect(await first).toBe("first");
    expect(await second).toBe("second");
  });

  it("cancel: aborts the handler of a running call and rejects the caller", async () => {
    const started = deferred();
    const aborted = deferred();
    const { client } = connect({
      ...baseHandlers,
      hang: (_, signal) =>
        new Promise<string>((resolve) => {
          started.resolve();
          signal.addEventListener(
            "abort",
            () => {
              aborted.resolve();
              resolve("stopped");
            },
            { once: true },
          );
        }),
    });
    const controller = new AbortController();

    const call = client.call("hang", undefined, {
      signal: controller.signal,
    });
    const outcome = call.catch((cause: unknown) => cause);
    await started.promise;
    controller.abort();

    expect(await outcome).toBeInstanceOf(CallAbortedError);
    await aborted.promise;
    await expect(client.call("echo", "still works")).resolves.toBe("still works");
  });

  it("cancel: never runs a queued call that was cancelled", async () => {
    const gate = deferred();
    const started = deferred();
    const ran: string[] = [];
    const { client } = connect({
      ...baseHandlers,
      block: async () => {
        started.resolve();
        await gate.promise;
        return "released";
      },
      echo: (input) => {
        ran.push(input);
        return input;
      },
    });
    const controller = new AbortController();

    const running = client.call("block", undefined);
    await started.promise;
    const queued = client.call("echo", "cancelled", {
      signal: controller.signal,
    });
    const outcome = queued.catch((cause: unknown) => cause);
    controller.abort();
    const after = client.call("echo", "after");
    gate.resolve();

    expect(await outcome).toBeInstanceOf(CallAbortedError);
    expect(await running).toBe("released");
    expect(await after).toBe("after");
    expect(ran).toEqual(["after"]);
  });

  it("cancel: rejects a call whose signal is already aborted without sending it", async () => {
    const { client } = connect(baseHandlers);
    const controller = new AbortController();
    controller.abort();

    await expect(client.call("echo", "x", { signal: controller.signal })).rejects.toBeInstanceOf(
      CallAbortedError,
    );
  });

  it("per-call timeout: fails only the call that ran past its timeout", async () => {
    const aborted = deferred();
    const started = deferred();
    const scheduler = new ManualScheduler();
    const { client } = connect(
      {
        ...baseHandlers,
        hang: (_, signal) =>
          new Promise<string>((_resolve, reject) => {
            started.resolve();
            signal.addEventListener(
              "abort",
              () => {
                aborted.resolve();
                reject(new Error("aborted"));
              },
              { once: true },
            );
          }),
      },
      { scheduler },
    );

    const outcome = client.call("hang", undefined).catch((cause: unknown) => cause);
    await started.promise;
    scheduler.fireAll();
    const error = await outcome;

    expect(error).toBeInstanceOf(PreviewError);
    expect(error).toMatchObject({ code: "timeout" });
    await aborted.promise;
    expect(client.failed()).toBe(false);
    await expect(client.call("echo", "next sheet")).resolves.toBe("next sheet");
  });

  it("bitmap cleanup: closes what an aborted call's handler returned", async () => {
    const { transferred, closed } = watchedPort();
    const started = deferred();
    const { client } = connect({
      ...baseHandlers,
      sendPort: (_, signal) =>
        new Promise<Transfer<string>>((resolve) => {
          started.resolve();
          signal.addEventListener("abort", () => resolve(new Transfer("late", [transferred])), {
            once: true,
          });
        }),
    });
    const controller = new AbortController();

    const outcome = client
      .call("sendPort", undefined, { signal: controller.signal })
      .catch((cause: unknown) => cause);
    await started.promise;
    controller.abort();

    expect(await outcome).toBeInstanceOf(CallAbortedError);
    await closed;
  });

  it("bitmap cleanup: closes what arrives for a call the window no longer waits for", async () => {
    const scheduler = new ManualScheduler();
    const { transferred, closed } = watchedPort();
    const { client, flushReplies, replyHeld } = connect(
      {
        ...baseHandlers,
        sendPort: () => new Transfer("done", [transferred]),
      },
      { holdReplies: true, scheduler },
    );

    // The worker finishes, but its reply is still on the way when the window gives up.
    const pendingCall = client.call("sendPort", undefined).catch((cause: unknown) => cause);
    await replyHeld;
    scheduler.fireAll();
    expect(await pendingCall).toMatchObject({ code: "timeout" });
    flushReplies();

    await closed;
  });

  it("bitmap cleanup: keeps what a live call receives open", async () => {
    const { port1, port2 } = channel();
    const { client } = connect({
      ...baseHandlers,
      returnPort: () => new Transfer(port1, [port1]),
    });

    const received = await client.call("returnPort", undefined);
    ports.push(received);
    const message = new Promise<unknown>((resolve) => {
      port2.addEventListener("message", (event) => resolve(event.data), { once: true });
    });
    port2.start();
    received.postMessage("still open", []);
    expect(await message).toBe("still open");
  });

  it("send failure: settles a call the worker could not receive and leaves no deadline", async () => {
    const scheduler = new ManualScheduler();
    const { client } = connect(baseHandlers, { scheduler });
    const { port1 } = channel();

    // A transfer list that names the same port twice fails structured cloning.
    await expect(client.call("echo", "x", { transfer: [port1, port1] })).rejects.toMatchObject({
      name: "DataCloneError",
    });
    expect(scheduler.pending).toBe(0);
    await expect(client.call("echo", "after")).resolves.toBe("after");
  });

  it("cancel: starts the next call only after a cancelled handler that ignores its signal settles", async () => {
    const { transferred, closed } = watchedPort();
    const started = deferred();
    const finishA = deferred();
    let state = "initial";
    let aSettled = false;
    const startedBeforeASettled: boolean[] = [];
    const { client, workerReceived } = connect({
      ...baseHandlers,
      sendPort: async () => {
        started.resolve();
        await finishA.promise;
        state = "written by A";
        aSettled = true;
        return new Transfer("late", [transferred]);
      },
      echo: () => {
        startedBeforeASettled.push(!aSettled);
        return state;
      },
    });
    const controller = new AbortController();

    const a = client
      .call("sendPort", undefined, { signal: controller.signal })
      .catch((cause: unknown) => cause);
    await started.promise;
    controller.abort();
    expect(await a).toBeInstanceOf(CallAbortedError);

    const b = client.call("echo", "ignored");
    // B is queued behind A, which is still running: it must not have seen A's write yet.
    expect(state).toBe("initial");
    // The worker holds A's call, A's cancel and B's call before A is released.
    await workerReceived(3);
    // B's handler would take its turn on the next timer turn if nothing held it back, so let
    // several turns pass while A is still blocked.
    for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(startedBeforeASettled).toEqual([]);

    finishA.resolve();

    expect(await b).toBe("written by A");
    expect(startedBeforeASettled).toEqual([false]);
    await closed;
  });

  it("cancel: stops a worker that does not acknowledge the cancel, and fails later calls at once", async () => {
    // Nothing serves port2, as when the worker is blocked in synchronous decoder code: it never
    // reads the call or its cancel.
    const { port1 } = channel();
    const scheduler = new ManualScheduler();
    const client = createWorkerClient<Methods>(
      Object.assign(port1, { terminate: () => port1.close() }),
      { scheduler },
    );
    const controller = new AbortController();

    const a = client
      .call("hang", undefined, { signal: controller.signal })
      .catch((cause: unknown) => cause);
    controller.abort();
    expect(await a).toBeInstanceOf(CallAbortedError);
    expect(client.failed()).toBe(false);

    scheduler.fireAll();

    expect(client.failed()).toBe(true);
    await expect(client.call("echo", "later")).rejects.toMatchObject({ code: "engineStopped" });
  });

  it("cancel: keeps the worker when it acknowledges a cancelled call in time", async () => {
    const scheduler = new ManualScheduler();
    const started = deferred();
    const { client } = connect(
      {
        ...baseHandlers,
        hang: (_, signal) =>
          new Promise<string>((resolve) => {
            started.resolve();
            signal.addEventListener("abort", () => resolve("stopped"), { once: true });
          }),
      },
      { scheduler },
    );
    const controller = new AbortController();

    const a = client
      .call("hang", undefined, { signal: controller.signal })
      .catch((cause: unknown) => cause);
    await started.promise;
    controller.abort();
    await a;
    await expect(client.call("echo", "next")).resolves.toBe("next");

    // The acknowledgement cleared the deadline, so nothing is left to stop the worker.
    expect(scheduler.pending).toBe(0);
    expect(client.failed()).toBe(false);
  });

  it("close: fails pending and later calls with a closed error", async () => {
    const started = deferred();
    const { client } = connect({
      ...baseHandlers,
      block: () =>
        new Promise<string>(() => {
          started.resolve();
        }),
    });

    const pending = client.call("block", undefined).catch((cause: unknown) => cause);
    await started.promise;
    client.close();

    expect(await pending).toBeInstanceOf(WorkerClosedError);
    expect(client.failed()).toBe(true);
    await expect(client.call("echo", "x")).rejects.toBeInstanceOf(WorkerClosedError);
  });
});

describe("message port endpoints", () => {
  it("starts both ends after listening, as a browser MessagePort requires", () => {
    const events: string[] = [];
    const endpoint = (name: string) => {
      const target = new EventTarget();
      return Object.assign(target, {
        addEventListener: (type: string, listener: EventListener) => {
          events.push(`${name}:listen:${type}`);
          EventTarget.prototype.addEventListener.call(target, type, listener);
        },
        postMessage: () => {},
        terminate: () => {},
        start: () => events.push(`${name}:start`),
      });
    };

    serveWorker<Methods>(endpoint("scope"), baseHandlers as never);
    createWorkerClient<Methods>(endpoint("worker"));

    expect(events.at(-1)).toBe("worker:start");
    expect(events.indexOf("scope:start")).toBeGreaterThan(events.indexOf("scope:listen:message"));
    expect(events.indexOf("worker:start")).toBeGreaterThan(
      events.lastIndexOf("worker:listen:messageerror"),
    );
  });
});
