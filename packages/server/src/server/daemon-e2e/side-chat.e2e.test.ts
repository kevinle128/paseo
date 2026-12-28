import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentPromptInput, AgentSessionConfig } from "../agent/agent-sdk-types.js";
import { createDaemonTestContext, type DaemonTestContext } from "../test-utils/index.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";

let ctx: DaemonTestContext;
let cwd: string;
let turns: Array<{ prompt: AgentPromptInput; config: AgentSessionConfig }>;

beforeEach(async () => {
  turns = [];
  ctx = await createDaemonTestContext({
    agentClients: createTestAgentClients({
      onStartTurn: (prompt, config) => turns.push({ prompt, config }),
    }),
  });
  cwd = mkdtempSync(path.join(tmpdir(), "side-chat-"));
});

afterEach(async () => {
  await ctx.cleanup();
  rmSync(cwd, { recursive: true, force: true });
}, 30_000);

test("opens a read-only background side chat that starts from the parent's snapshot", async () => {
  const parent = await ctx.client.createAgent({ provider: "claude", cwd });
  await ctx.client.sendMessage(parent.id, "Start background work");
  expect((await ctx.client.waitForFinish(parent.id, 15_000)).status).toBe("idle");

  const { agentId } = await ctx.client.createSideChat(parent.id, {
    initialPrompt: "What did you do?",
  });

  const side = (await ctx.client.fetchAgent(agentId))?.agent;
  expect(side).toMatchObject({
    provider: "claude",
    background: true,
    labels: {
      "paseo.side-chat-of": parent.id,
      "paseo.parent-agent-id": parent.id,
    },
  });
  await ctx.client.waitForFinish(agentId, 15_000);
  const sideTurn = turns.find((turn) => turn.config.sideChat);
  expect(sideTurn?.config.sideChat).toMatchObject({ parentAgentId: parent.id });
  const firstPrompt = JSON.stringify(sideTurn?.prompt);
  expect(firstPrompt).toContain("Start background work");
  expect(firstPrompt).toContain("Side conversation boundary.");
  expect(firstPrompt).toContain("What did you do?");
  expect(firstPrompt.indexOf("Side conversation boundary.")).toBeLessThan(
    firstPrompt.indexOf("What did you do?"),
  );
  // The parent keeps its own history: nothing from the side chat reaches it.
  const parentTimeline = await ctx.client.fetchAgentTimeline(parent.id, {
    direction: "tail",
    limit: 0,
  });
  expect(JSON.stringify(parentTimeline.entries)).not.toContain("What did you do?");
}, 60_000);

test("holds the snapshot until the first message, then sends it once, in front of that message", async () => {
  const parent = await ctx.client.createAgent({ provider: "claude", cwd });
  await ctx.client.sendMessage(parent.id, "Start background work");
  expect((await ctx.client.waitForFinish(parent.id, 15_000)).status).toBe("idle");
  const turnsBefore = turns.length;

  const { agentId } = await ctx.client.createSideChat(parent.id);

  // No question yet, so no turn starts and nothing is spent.
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(turns).toHaveLength(turnsBefore);

  await ctx.client.sendMessage(agentId, "What did you do?");
  await ctx.client.waitForFinish(agentId, 15_000);
  const first = JSON.stringify(turns.at(-1)?.prompt);
  expect(first).toContain("Start background work");
  expect(first).toContain("Side conversation boundary.");
  expect(first.indexOf("Side conversation boundary.")).toBeLessThan(
    first.indexOf("What did you do?"),
  );
  // The title comes from the user's text, not the snapshot.
  expect((await ctx.client.fetchAgent(agentId))?.agent.title).toBe("What did you do?");

  await ctx.client.sendMessage(agentId, "And then?");
  await ctx.client.waitForFinish(agentId, 15_000);
  const second = JSON.stringify(turns.at(-1)?.prompt);
  expect(second).toContain("And then?");
  expect(second).not.toContain("Side conversation boundary.");
}, 60_000);

test("uses the caller's id, hides the side chat from lists, repeats safely and deletes it with no record left", async () => {
  const parent = await ctx.client.createAgent({ provider: "claude", cwd });
  const agentId = randomUUID();

  const first = await ctx.client.createSideChat(parent.id, { agentId });
  const again = await ctx.client.createSideChat(parent.id, { agentId });

  expect(first.agentId).toBe(agentId);
  expect(again.agentId).toBe(agentId);
  expect((await ctx.client.fetchAgent(agentId))?.agent.id).toBe(agentId);
  for (const includeBackground of [false, true]) {
    const listed = await ctx.client.fetchAgents({ includeBackground });
    expect(listed.entries.map((entry) => entry.agent.id)).not.toContain(agentId);
  }

  await ctx.client.deleteAgent(agentId);

  expect((await ctx.client.fetchAgent(agentId))?.agent ?? null).toBeNull();
}, 60_000);

test("refuses a provider that cannot enforce read-only, and an unknown parent", async () => {
  const parent = await ctx.client.createAgent({ provider: "opencode", cwd });

  await expect(ctx.client.createSideChat(parent.id)).rejects.toThrow(
    /does not support a read-only side chat/,
  );
  await expect(ctx.client.createSideChat("missing-agent")).rejects.toThrow(/not found/);
}, 60_000);

async function sideChatConfig(parentId: string) {
  const { agentId } = await ctx.client.createSideChat(parentId, { initialPrompt: "Question?" });
  await ctx.client.waitForFinish(agentId, 15_000);
  return { agentId, sideChat: turns.findLast((turn) => turn.config.sideChat)?.config.sideChat };
}

test.each([
  ["claude", "bypassPermissions", true],
  ["claude", "default", undefined],
  ["codex", "full-access", true],
  ["codex", "auto", undefined],
])(
  "a side chat of a %s parent in %s approves MCP tools: %s",
  async (provider, modeId, approveMcpTools) => {
    const parent = await ctx.client.createAgent({ provider, cwd, modeId });

    const { agentId, sideChat } = await sideChatConfig(parent.id);

    expect(sideChat?.parentAgentId).toBe(parent.id);
    expect(sideChat?.approveMcpTools).toBe(approveMcpTools);
    await expect(ctx.client.setAgentMode(agentId, modeId)).rejects.toThrow(/mode is fixed/);
  },
  60_000,
);

test("reads the parent's mode when the side chat opens, not when the parent was created", async () => {
  const parent = await ctx.client.createAgent({ provider: "claude", cwd, modeId: "default" });
  await ctx.client.setAgentMode(parent.id, "bypassPermissions");

  const { sideChat } = await sideChatConfig(parent.id);

  expect(sideChat?.approveMcpTools).toBe(true);
}, 60_000);

test("reads the stored mode of a parent that is not loaded", async () => {
  const parent = await ctx.client.createAgent({
    provider: "codex",
    cwd,
    modeId: "full-access",
  });
  await ctx.daemon.daemon.agentManager.closeAgent(parent.id);

  const { sideChat } = await sideChatConfig(parent.id);

  expect(sideChat?.approveMcpTools).toBe(true);
}, 60_000);
