import { describe, expect, it, vi } from "vitest";
import { PendingPluginAction } from "./pending-plugin-action";

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("PendingPluginAction", () => {
  it("sends at once when nothing is pending", async () => {
    const pending = new PendingPluginAction();
    const send = vi.fn();

    const outcome = pending.submit(send);

    expect(send).toHaveBeenCalledTimes(1);
    await expect(outcome).resolves.toBe("sent");
  });

  it("waits for a pending action and then sends once", async () => {
    const pending = new PendingPluginAction();
    const action = deferred();
    const send = vi.fn();
    pending.trackAction(action.promise);

    const outcome = pending.submit(send);
    await Promise.resolve();
    expect(send).not.toHaveBeenCalled();

    action.resolve();
    await expect(outcome).resolves.toBe("sent");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("ignores a second submit while one waits", async () => {
    const pending = new PendingPluginAction();
    const action = deferred();
    const send = vi.fn();
    pending.trackAction(action.promise);

    const first = pending.submit(send);
    const second = pending.submit(send);
    action.resolve();

    await expect(second).resolves.toBe("ignored");
    await expect(first).resolves.toBe("sent");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("lets the waiting submit send when the action fails", async () => {
    const pending = new PendingPluginAction();
    const action = deferred();
    const send = vi.fn();
    pending.trackAction(action.promise);

    const outcome = pending.submit(send);
    action.reject(new Error("boom"));

    await expect(outcome).resolves.toBe("sent");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("sends at once after an action has settled", async () => {
    const pending = new PendingPluginAction();
    pending.trackAction(Promise.resolve());
    await new Promise((resolve) => setTimeout(resolve, 0));
    const send = vi.fn();

    await pending.submit(send);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it("ignores a submit while a command is pending and accepts one after it settles", async () => {
    const pending = new PendingPluginAction();
    const command = deferred();
    const send = vi.fn();
    pending.trackCommand(command.promise);

    expect(pending.isCommandPending()).toBe(true);
    await expect(pending.submit(send)).resolves.toBe("ignored");
    expect(send).not.toHaveBeenCalled();

    command.reject(new Error("boom"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(pending.isCommandPending()).toBe(false);
    await expect(pending.submit(send)).resolves.toBe("sent");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("reports that a submit will wait only while an action runs and no submit waits yet", async () => {
    const pending = new PendingPluginAction();
    const action = deferred();
    expect(pending.willWait()).toBe(false);

    pending.trackAction(action.promise);
    expect(pending.willWait()).toBe(true);

    const outcome = pending.submit(() => undefined);
    expect(pending.willWait()).toBe(false);

    action.resolve();
    await outcome;
  });

  it("waits for every pending action, including one started during the wait", async () => {
    const pending = new PendingPluginAction();
    const first = deferred();
    const second = deferred();
    const send = vi.fn();
    pending.trackAction(first.promise);

    const outcome = pending.submit(send);
    pending.trackAction(second.promise);
    first.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(send).not.toHaveBeenCalled();

    second.resolve();
    await expect(outcome).resolves.toBe("sent");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("drops a waiting submit when the composer no longer owns it", async () => {
    const pending = new PendingPluginAction();
    const action = deferred();
    const send = vi.fn();
    let owned = true;
    pending.trackAction(action.promise);

    const outcome = pending.submit(send, () => owned);
    owned = false;
    action.resolve();

    await expect(outcome).resolves.toBe("ignored");
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps ignoring submits until the whole command, delivery included, has settled", async () => {
    const pending = new PendingPluginAction();
    const callback = deferred();
    const delivery = deferred();
    const send = vi.fn();
    pending.trackCommand(
      (async () => {
        await callback.promise;
        await delivery.promise;
      })(),
    );

    callback.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await expect(pending.submit(send)).resolves.toBe("ignored");

    delivery.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await expect(pending.submit(send)).resolves.toBe("sent");
    expect(send).toHaveBeenCalledTimes(1);
  });
});
