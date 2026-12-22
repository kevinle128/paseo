import { expect, test } from "vitest";
import type { PermissionMode, Query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import type { AgentStreamEvent } from "../../agent-sdk-types.js";
import { ClaudeAgentClient } from "./agent.js";
import type { ClaudeQueryInput } from "./query.js";

const OUTSIDE_PLAN_MODEL = "claude-sonnet-5-5";
const PLAN_MODEL = "claude-opus-4-8";

// The models the CLI resolves its sonnet and opus aliases to; tests change them for a version
// the manifest does not list.
let outsidePlanModel = OUTSIDE_PLAN_MODEL;
let planModel = PLAN_MODEL;

// A turn that reports no model, as when the CLI has not answered under the alias yet.
let reportModels = true;
// A local command such as /model produces no model answer, only init.
let answerReportsModel = true;
// What init names; it can lag behind a `/model` command that ran in the same turn.
let initModel = OUTSIDE_PLAN_MODEL;

// Mimics the CLI under opusplan: init always reports the outside-plan model, while the model
// that answers a turn depends on the permission mode when the turn starts.
class OpusPlanQuery {
  private mode: PermissionMode;
  private readonly output: AsyncGenerator<SDKMessage>;

  constructor(input: ClaudeQueryInput) {
    this.mode = (input.options.permissionMode ?? "default") as PermissionMode;
    this.output = this.events(input);
  }

  private async *events(input: ClaudeQueryInput): AsyncGenerator<SDKMessage> {
    if (typeof input.prompt === "string") throw new Error("Expected streaming input");
    for await (const _prompt of input.prompt) {
      yield {
        type: "system",
        subtype: "init",
        session_id: "opusplan-session",
        ...(reportModels ? { model: initModel } : {}),
        permissionMode: this.mode,
      } as SDKMessage;
      yield {
        type: "assistant",
        message: {
          ...(reportModels && answerReportsModel
            ? { model: this.mode === "plan" ? planModel : outsidePlanModel }
            : {}),
          content: [{ type: "text", text: "ok" }],
        },
      } as SDKMessage;
      yield {
        type: "result",
        subtype: "success",
        usage: { input_tokens: 1, cache_read_input_tokens: 0, output_tokens: 1 },
        total_cost_usd: 0,
      } as SDKMessage;
    }
  }

  next() {
    return this.output.next();
  }
  return() {
    return this.output.return();
  }
  close() {}
  async interrupt() {}
  async setPermissionMode(next: PermissionMode) {
    this.mode = next;
  }
  async setModel() {}
  async supportedCommands() {
    return [];
  }
  async supportedModels() {
    return [
      { value: "default", displayName: "Default", description: "" },
      {
        value: "sonnet",
        resolvedModel: outsidePlanModel,
        displayName: "Sonnet",
        description: "",
      },
      { value: "opus", resolvedModel: planModel, displayName: "Opus", description: "" },
    ];
  }
  [Symbol.asyncIterator]() {
    return this;
  }
}

async function createOpusPlanSession(model: string, modeId: PermissionMode) {
  const client = new ClaudeAgentClient({
    logger: createTestLogger(),
    resolveBinary: async () => "/test/claude",
    queryFactory: (input) => new OpusPlanQuery(input) as unknown as Query,
  });
  const session = await client.createSession({
    provider: "claude",
    cwd: process.cwd(),
    model,
    modeId,
  });
  async function runTurn(prompt: string) {
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const unsubscribe = session.subscribe((event: AgentStreamEvent) => {
      if (event.type === "turn_completed" || event.type === "turn_failed") finish();
    });
    await session.startTurn(prompt);
    await done;
    unsubscribe();
  }
  return { session, runTurn };
}

test("an opusplan session reports the model that answered in each mode", async () => {
  const { session, runTurn } = await createOpusPlanSession("opusplan", "acceptEdits");
  try {
    await runTurn("outside plan");
    expect(await session.getRuntimeInfo()).toMatchObject({
      model: "opusplan",
      extra: { runtimeModel: OUTSIDE_PLAN_MODEL },
    });

    await session.setMode("plan");
    await runTurn("inside plan");
    expect((await session.getRuntimeInfo()).extra?.runtimeModel).toBe(PLAN_MODEL);

    await session.setMode("acceptEdits");
    // The outside-plan model is already known, so leaving plan mode shows it before the next turn.
    expect((await session.getRuntimeInfo()).extra?.runtimeModel).toBe(OUTSIDE_PLAN_MODEL);
  } finally {
    await session.close();
  }
});

test("a chat /model command makes the session follow the model the CLI switched to", async () => {
  const { session, runTurn } = await createOpusPlanSession("claude-opus-4-8", "acceptEdits");
  try {
    await runTurn("/model opusplan");
    expect(await session.getRuntimeInfo()).toMatchObject({ model: "opusplan" });
  } finally {
    await session.close();
  }
});

test("an opusplan session names the model for the current mode before any turn reported one", async () => {
  reportModels = false;
  const { session, runTurn } = await createOpusPlanSession("opusplan", "plan");
  try {
    await runTurn("hello");
    expect((await session.getRuntimeInfo()).extra?.runtimeModel).toBe(PLAN_MODEL);
    await session.setMode("acceptEdits");
    expect((await session.getRuntimeInfo()).extra?.runtimeModel).toBe(OUTSIDE_PLAN_MODEL);
  } finally {
    reportModels = true;
    await session.close();
  }
});

test("a stale init model after a chat /model command is not taken for the outside-plan model", async () => {
  initModel = PLAN_MODEL;
  answerReportsModel = false;
  const { session, runTurn } = await createOpusPlanSession("claude-opus-4-8", "acceptEdits");
  try {
    await runTurn("/model opusplan");
    // Init still names the model the session had before the command. The turn answered no model,
    // so the label comes from what the sonnet alias resolves to, not from init.
    expect((await session.getRuntimeInfo()).extra?.runtimeModel).toBe(OUTSIDE_PLAN_MODEL);
  } finally {
    initModel = OUTSIDE_PLAN_MODEL;
    answerReportsModel = true;
    await session.close();
  }
});

test("an opusplan session names a model the manifest does not list by its own id", async () => {
  outsidePlanModel = "claude-sonnet-5-6";
  planModel = "claude-opus-5-6";
  reportModels = false;
  const { session, runTurn } = await createOpusPlanSession("opusplan", "plan");
  try {
    await runTurn("hello");
    expect((await session.getRuntimeInfo()).extra?.runtimeModel).toBe("claude-opus-5-6");
    await session.setMode("acceptEdits");
    expect((await session.getRuntimeInfo()).extra?.runtimeModel).toBe("claude-sonnet-5-6");
  } finally {
    outsidePlanModel = OUTSIDE_PLAN_MODEL;
    planModel = PLAN_MODEL;
    reportModels = true;
    await session.close();
  }
});

test("an opusplan session remembers the id of an answer from a model the manifest does not list", async () => {
  outsidePlanModel = "claude-sonnet-5-6";
  planModel = "claude-opus-5-6";
  const { session, runTurn } = await createOpusPlanSession("opusplan", "plan");
  try {
    await runTurn("inside plan");
    expect((await session.getRuntimeInfo()).extra?.runtimeModel).toBe("claude-opus-5-6");
  } finally {
    outsidePlanModel = OUTSIDE_PLAN_MODEL;
    planModel = PLAN_MODEL;
    await session.close();
  }
});
