import { describe, expect, it, vi } from "vitest";
import { finishDraftCommand, type DraftCommandOwner } from "./draft-command-lifecycle";

function setup(overrides: { deliver?: () => Promise<void>; failed?: boolean } = {}) {
  const owner: DraftCommandOwner = {
    mounted: true,
    draftKey: "d1",
    revision: 1,
    agentCreated: false,
  };
  const calls: string[] = [];
  const hooks = {
    settled: Promise.resolve({ text: "hello" }),
    failed: () => overrides.failed ?? false,
    started: { draftKey: "d1", revision: 1 },
    typedInput: "/new   spaced  ",
    current: () => ({ ...owner }),
    settleRender: async () => undefined,
    clearInput: () => {
      calls.push("clear-input");
      owner.revision += 1;
    },
    deliver: overrides.deliver ?? (async () => void calls.push("deliver")),
    clearDraft: () => void calls.push("clear-draft"),
    restoreInput: vi.fn((text: string) => void calls.push(`restore:${text}`)),
    onDeliveryError: () => void calls.push("error"),
    onDropped: () => void calls.push("dropped"),
  };
  return { owner, calls, hooks };
}

describe("finishDraftCommand", () => {
  it("delivers the result, then clears the draft", async () => {
    const { calls, hooks } = setup();

    await finishDraftCommand(hooks);

    expect(calls).toEqual(["clear-input", "deliver", "clear-draft"]);
  });

  it("does nothing after a failed command", async () => {
    const { calls, hooks } = setup({ failed: true });

    await finishDraftCommand(hooks);

    expect(calls).toEqual([]);
  });

  it("drops the result when the draft changed while the command ran", async () => {
    const { owner, calls, hooks } = setup();
    owner.revision = 5;

    await finishDraftCommand(hooks);

    expect(calls).toEqual(["dropped"]);
  });

  it("restores the exact original input when delivery fails and nothing changed since", async () => {
    const { calls, hooks } = setup({
      deliver: async () => {
        throw new Error("create failed");
      },
    });

    await finishDraftCommand(hooks);

    expect(calls).toEqual(["clear-input", "error", "restore:/new   spaced  "]);
  });

  it("keeps a newer edit when delivery fails after the draft changed", async () => {
    const setupResult = setup();
    const { owner, calls, hooks } = setupResult;
    hooks.deliver = async () => {
      owner.revision += 1;
      throw new Error("create failed");
    };

    await finishDraftCommand(hooks);

    expect(calls).toEqual(["clear-input", "error"]);
    expect(hooks.restoreInput).not.toHaveBeenCalled();
  });

  it("keeps the draft when the composer closed during delivery", async () => {
    const { owner, calls, hooks } = setup();
    hooks.deliver = async () => {
      owner.mounted = false;
    };

    await finishDraftCommand(hooks);

    expect(calls).toEqual(["clear-input"]);
  });

  it("only clears the input when the command returned no message", async () => {
    const { calls, hooks } = setup();
    hooks.settled = Promise.resolve(undefined as never);

    await finishDraftCommand(hooks);

    expect(calls).toEqual(["clear-input"]);
  });
});
