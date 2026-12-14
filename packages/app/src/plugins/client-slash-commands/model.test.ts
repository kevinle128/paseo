import { describe, expect, it, vi } from "vitest";
import {
  canApplyDraftCommandResult,
  executePluginClientSlashCommand,
  mergeSlashCommandSources,
  parseDraftSlashCommandResult,
  resolvePluginClientSlashCommand,
  selectPluginSlashCommands,
} from "./model";

describe("plugin client slash commands", () => {
  it("uses built-in, plugin, then provider precedence", () => {
    const collision = vi.fn();
    const result = mergeSlashCommandSources({
      builtIn: [{ name: "clear", aliases: ["new"] }],
      plugins: [
        { name: "clear", pluginId: "review" },
        { name: "new", pluginId: "alias-collision" },
        { name: "review", pluginId: "alpha" },
        { name: "review", pluginId: "beta" },
      ],
      provider: [{ name: "review" }, { name: "usage" }],
      onPluginCollision: collision,
    });

    expect(result.map(({ source, command }) => `${source}:${command.name}`)).toEqual([
      "built-in:clear",
      "plugin:review",
      "provider:usage",
    ]);
    expect(collision).toHaveBeenCalledTimes(3);
  });

  it("passes the trimmed raw remainder as args", () => {
    const command = { name: "review" };
    expect(
      resolvePluginClientSlashCommand({
        text: "  /review   foo bar  ",
        commands: [command],
      }),
    ).toEqual({ command, args: "foo bar" });
    expect(
      resolvePluginClientSlashCommand({
        text: "/another-command foo",
        commands: [command],
      }),
    ).toBeNull();
  });

  it("runs the client handler and reports failures", async () => {
    const run = vi.fn(async (_args: string) => undefined);
    const onError = vi.fn();
    await executePluginClientSlashCommand({ command: { run }, args: "foo", onError });
    expect(run).toHaveBeenCalledWith("foo");
    expect(onError).not.toHaveBeenCalled();

    const failure = new Error("review failed");
    await executePluginClientSlashCommand({
      command: { run: vi.fn().mockRejectedValue(failure) },
      args: "bar",
      onError,
    });
    expect(onError).toHaveBeenCalledWith(failure);
  });

  it("returns the command's result", async () => {
    const run = vi.fn(async (_args: string) => ({ text: "hello" }));

    await expect(
      executePluginClientSlashCommand({ command: { run }, args: "x", onError: vi.fn() }),
    ).resolves.toEqual({ text: "hello" });
  });

  it("starts the command at once and leaves a never-resolving handler pending", () => {
    const run = vi.fn(() => new Promise<void>(() => undefined));

    const outcome = executePluginClientSlashCommand({
      command: { run },
      args: "foo",
      onError: vi.fn(),
    });

    expect(outcome).toBeInstanceOf(Promise);
    expect(run).toHaveBeenCalledWith("foo");
  });

  it("reports a handler that throws before it returns a promise", async () => {
    const failure = new Error("sync failure");
    const onError = vi.fn();

    await executePluginClientSlashCommand({
      command: {
        run: () => {
          throw failure;
        },
      },
      args: "",
      onError,
    });

    expect(onError).toHaveBeenCalledWith(failure);
  });
});

describe("selectPluginSlashCommands", () => {
  const workspaceCommand = { name: "ws", context: "workspace" as const };
  const agentCommand = { name: "agent", context: "agent" as const };
  const draftCommand = { name: "draft", context: "agent" as const, draft: {} };
  const commands = [workspaceCommand, agentCommand, draftCommand];

  it("keeps only agent commands that have draft in a draft pane", () => {
    expect(
      selectPluginSlashCommands({
        commands,
        context: "draft",
        agentExists: false,
        workspaceExists: true,
      }),
    ).toEqual([workspaceCommand, draftCommand]);
  });

  it("keeps every agent command in a pane with a running agent", () => {
    expect(
      selectPluginSlashCommands({
        commands,
        context: "agent",
        agentExists: true,
        workspaceExists: true,
      }),
    ).toEqual(commands);
  });

  it("hides agent commands when the agent is gone and everything without a workspace", () => {
    expect(
      selectPluginSlashCommands({
        commands,
        context: "agent",
        agentExists: false,
        workspaceExists: true,
      }),
    ).toEqual([workspaceCommand]);
    expect(
      selectPluginSlashCommands({
        commands,
        context: "draft",
        agentExists: false,
        workspaceExists: false,
      }),
    ).toEqual([]);
  });
});

describe("parseDraftSlashCommandResult", () => {
  it("returns null when the command returned nothing", () => {
    expect(parseDraftSlashCommandResult("new", undefined)).toBeNull();
  });

  it("returns the text and plain-text attachments", () => {
    expect(
      parseDraftSlashCommandResult("new", {
        text: "hello",
        attachments: [{ title: "note", text: "body" }],
      }),
    ).toEqual({ text: "hello", attachments: [{ title: "note", text: "body" }] });
    expect(parseDraftSlashCommandResult("new", { text: "hello" })).toEqual({
      text: "hello",
      attachments: [],
    });
  });

  it("rejects a result that is not a message", () => {
    expect(() => parseDraftSlashCommandResult("new", "hello")).toThrow("invalid draft result");
    expect(() => parseDraftSlashCommandResult("new", { text: "  " })).toThrow(
      "invalid draft result",
    );
    expect(() =>
      parseDraftSlashCommandResult("new", { text: "x", attachments: [{ title: "only" }] }),
    ).toThrow("invalid draft result");
  });
});

describe("canApplyDraftCommandResult", () => {
  const same = {
    mounted: true,
    startedDraftKey: "draft-1",
    currentDraftKey: "draft-1",
    startedRevision: 3,
    currentRevision: 3,
    agentCreated: false,
  };

  it("applies a result for the same, unchanged, mounted draft", () => {
    expect(canApplyDraftCommandResult(same)).toBe(true);
  });

  it("drops the result when the composer unmounted", () => {
    expect(canApplyDraftCommandResult({ ...same, mounted: false })).toBe(false);
  });

  it("drops the result when the draft changed", () => {
    expect(canApplyDraftCommandResult({ ...same, currentDraftKey: "draft-2" })).toBe(false);
  });

  it("drops the result when the draft was edited", () => {
    expect(canApplyDraftCommandResult({ ...same, currentRevision: 4 })).toBe(false);
  });

  it("drops the result when an agent was created meanwhile", () => {
    expect(canApplyDraftCommandResult({ ...same, agentCreated: true })).toBe(false);
  });
});
