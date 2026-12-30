import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { createTestAgentMessages } from "../../test-utils/agent-messages.js";
import { createTestAgentClient } from "../../test-utils/fake-agent-client.js";
import { openDaemonDatabase, type DaemonDatabase } from "../../database/index.js";
import { AgentManager } from "../agent-manager.js";
import { AgentTurnStartRejectedError } from "../agent-prompt.js";
import type { AgentPromptInput, AgentTimelineItem } from "../agent-sdk-types.js";
import { AgentStorage } from "../agent-storage.js";
import type { AgentPromptSource } from "./envelope.js";
import {
  agentMessageQueueSchema,
  createAgentMessageDelivery,
  createSqliteAgentMessageQueueStore,
  MAX_AGENT_QUEUE_DEPTH,
  parseAgentMessages,
  projectAgentMessages,
  type AgentMessageDelivery,
  type AgentMessageQueueStore,
} from "./index.js";

const peer = { kind: "agent-message" as const, agentId: "worker" };

async function createHome(): Promise<string> {
  const paseoHome = await mkdtemp(join(tmpdir(), "paseo-queue-durability-"));
  onTestFinished(() => rm(paseoHome, { recursive: true, force: true }));
  return paseoHome;
}

const openDatabases: DaemonDatabase[] = [];

function openQueueDatabase(paseoHome: string): DaemonDatabase {
  const database = openDaemonDatabase({
    path: join(paseoHome, "paseo.db"),
    modules: [agentMessageQueueSchema],
    logger: createTestLogger(),
  });
  openDatabases.push(database);
  onTestFinished(() => {
    database.close();
    const index = openDatabases.indexOf(database);
    if (index >= 0) openDatabases.splice(index, 1);
  });
  return database;
}

interface DaemonOptions {
  running?: boolean;
  /** The provider takes the prompt and the daemon dies before hearing back. */
  neverAnswers?: boolean;
  refuseStart?: () => boolean;
  history?: Record<string, AgentTimelineItem[]>;
  status?: Record<string, "active" | "archived" | "deleted">;
}

/** The real store, with a way to wait until every write the delivery asked for has finished. */
function trackWrites(store: AgentMessageQueueStore) {
  let started = 0;
  const inFlight = new Set<Promise<unknown>>();
  const tracked = new Proxy(store, {
    get: (target, name: keyof AgentMessageQueueStore) => {
      const operation = target[name] as (...args: unknown[]) => Promise<unknown>;
      return (...args: unknown[]) => {
        const result = operation.apply(target, args);
        started++;
        inFlight.add(result);
        void result.finally(() => inFlight.delete(result)).catch(() => undefined);
        return result;
      };
    },
  });
  /** Done once nothing is in flight and nothing new started for a few turns of the event loop. */
  async function settle(): Promise<void> {
    for (let quiet = 0, seen = started; quiet < 5; ) {
      await Promise.allSettled(inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      quiet = inFlight.size === 0 && seen === started ? quiet + 1 : 0;
      seen = started;
    }
  }
  return { store: tracked, settle };
}

/** One daemon process over `paseo.db` in `paseoHome`. Open another to restart it. */
function openDaemon(paseoHome: string, options: DaemonOptions = {}) {
  const database = openQueueDatabase(paseoHome);
  const { store, settle } = trackWrites(createSqliteAgentMessageQueueStore(database));
  const sent: Array<{ ids: readonly string[]; behavior: string; prompt: AgentPromptInput }> = [];
  const withdrawn: string[] = [];
  const errors: unknown[] = [];
  const timers = new Set<() => void>();
  const settleListeners = new Set<(recipientId: string) => void>();
  const stopListeners = new Set<(recipientId: string) => void>();
  let running = options.running ?? false;
  const delivery = createAgentMessageDelivery({
    store,
    paseoHome,
    schedule: (_delayMs, callback) => {
      timers.add(callback);
      return () => timers.delete(callback);
    },
    isRunning: () => running,
    subscribe: (listener) => {
      settleListeners.add(listener);
      return () => settleListeners.delete(listener);
    },
    onStop: (listener) => {
      stopListeners.add(listener);
      return () => stopListeners.delete(listener);
    },
    recipientStatus: async (recipientId) => options.status?.[recipientId] ?? "active",
    readHistory: async (recipientId) => options.history?.[recipientId] ?? [],
    dispatch: async (request) => {
      if (!request.admit()) throw new Error("The prompt was not admitted");
      if (options.refuseStart?.()) throw new AgentTurnStartRejectedError("no turn");
      sent.push({
        ids: request.messageIds,
        behavior: request.activeTurnBehavior,
        prompt: request.prompt,
      });
      if (options.neverAnswers) await new Promise<never>(() => {});
      running = true;
      return "turn_started";
    },
    onError: (error) => {
      errors.push(error);
    },
  });
  delivery.onWithdrawn(({ id }) => {
    withdrawn.push(id);
  });
  return {
    delivery,
    store,
    errors,
    sent,
    withdrawn,
    settle,
    ids: () => sent.map((dispatch) => dispatch.ids),
    saved: async (recipientId: string) =>
      (await store.listByRecipient(recipientId)).map(({ id, state, held }) => ({
        id,
        state,
        held,
      })),
    /** Every scheduled quiet window and retry comes due. */
    async tick() {
      const due = Array.from(timers);
      timers.clear();
      for (const callback of due) callback();
      await settle();
    },
    async stop() {
      for (const listener of stopListeners) listener("parent");
      running = false;
      await settle();
    },
    async endTurn() {
      running = false;
      for (const listener of settleListeners) listener("parent");
      await settle();
    },
  };
}

function queue(
  delivery: AgentMessageDelivery,
  messageId: string,
  extra: Partial<Parameters<AgentMessageDelivery["enqueue"]>[0]> = {},
) {
  return delivery.enqueue({
    recipientId: "parent",
    messageId,
    source: peer,
    text: messageId,
    ...extra,
  });
}

test("admission refuses an empty message and a full queue, and saves neither", async () => {
  const daemon = openDaemon(await createHome(), { running: true });
  await expect(queue(daemon.delivery, "empty", { text: "  " })).rejects.toThrow("empty");
  expect(await daemon.saved("parent")).toEqual([]);

  for (let index = 0; index < MAX_AGENT_QUEUE_DEPTH; index++)
    await queue(daemon.delivery, `m${index}`);
  await expect(queue(daemon.delivery, "overflow")).rejects.toThrow(
    `already has ${MAX_AGENT_QUEUE_DEPTH} queued messages`,
  );
  expect(await daemon.saved("parent")).toHaveLength(MAX_AGENT_QUEUE_DEPTH);
  await daemon.delivery.close();
});

test("a retried admission is the same message, and a reused id for another request is refused", async () => {
  const home = await createHome();
  const first = openDaemon(home, { running: true });
  await queue(first.delivery, "report", { fingerprint: "a" });
  await queue(first.delivery, "report", { fingerprint: "a" });
  await expect(queue(first.delivery, "report", { fingerprint: "b" })).rejects.toThrow(
    "agent_request_key_conflict",
  );
  await first.delivery.close();

  const second = openDaemon(home, { running: true });
  await second.delivery.start();
  await queue(second.delivery, "report", { fingerprint: "a" });
  await expect(queue(second.delivery, "report", { fingerprint: "b" })).rejects.toThrow(
    "agent_request_key_conflict",
  );
  expect(await second.saved("parent")).toMatchObject([{ id: "report" }]);
  await second.endTurn();
  expect(second.ids()).toEqual([["report"]]);
  await second.delivery.close();
});

test("a dispatch the crash interrupted is removed if the history shows it, and sent again if not", async () => {
  const home = await createHome();
  const crashed = openDaemon(home, { neverAnswers: true });
  await queue(crashed.delivery, "seen", { recipientId: "received", activeTurnBehavior: "steer" });
  await queue(crashed.delivery, "unseen", { recipientId: "lost", activeTurnBehavior: "steer" });
  await crashed.settle();
  expect(await crashed.saved("received")).toMatchObject([{ id: "seen", state: "dispatching" }]);
  expect(await crashed.saved("lost")).toMatchObject([{ id: "unseen", state: "dispatching" }]);

  const received = crashed.sent.find((dispatch) => dispatch.ids[0] === "seen")!;
  const restarted = openDaemon(home, {
    history: {
      received: projectAgentMessages({ type: "user_message", text: String(received.prompt) }),
    },
  });
  await restarted.delivery.start();
  await restarted.settle();
  await restarted.tick();

  expect(restarted.ids()).toEqual([["unseen"]]);
  expect(await restarted.saved("received")).toEqual([]);
  expect(await restarted.saved("lost")).toEqual([]);
  await restarted.delivery.close();
});

test("a person's lone prompt counts as received when the history ends with its exact text", async () => {
  const home = await createHome();
  const crashed = openDaemon(home, { neverAnswers: true });
  await queue(crashed.delivery, "decision", { source: undefined, text: "Approve D4" });
  await crashed.settle();

  const restarted = openDaemon(home, {
    history: { parent: [{ type: "user_message", text: "Approve D4" }] },
  });
  await restarted.delivery.start();
  await restarted.settle();
  await restarted.tick();

  expect(restarted.ids()).toEqual([]);
  expect(await restarted.saved("parent")).toEqual([]);
  await restarted.delivery.close();
});

test("a queued message survives a restart and waits for the recipient's restart resume", async () => {
  const home = await createHome();
  const first = openDaemon(home, { running: true });
  await queue(first.delivery, "report");
  await first.delivery.close();

  const second = openDaemon(home);
  let resumed!: () => void;
  const resume = new Promise<void>((resolve) => {
    resumed = resolve;
  });
  await second.delivery.start({ waitForResume: () => resume });
  await second.tick();
  await second.endTurn();
  expect(second.ids()).toEqual([]);
  expect(second.delivery.hasPending("parent")).toBe(true);

  resumed();
  await second.settle();
  expect(second.ids()).toEqual([["report"]]);
  expect(await second.saved("parent")).toEqual([]);
  await second.delivery.close();
});

test("Stop holds the queue across a restart until it is promoted", async () => {
  const home = await createHome();
  const first = openDaemon(home, { running: true });
  await queue(first.delivery, "one");
  await queue(first.delivery, "two", { activeTurnBehavior: "queue" });
  await first.stop();
  await first.delivery.close();
  expect(await first.saved("parent")).toEqual([
    { id: "one", state: "queued", held: true },
    { id: "two", state: "queued", held: true },
  ]);

  const second = openDaemon(home);
  await second.delivery.start();
  await second.tick();
  await second.endTurn();
  expect(second.ids()).toEqual([]);
  expect(await second.delivery.list("parent")).toMatchObject({
    held: true,
    items: [{ id: "one" }, { id: "two" }],
  });

  await expect(second.delivery.promote("parent", "two", "steer")).resolves.toBe("promoted");
  await second.settle();
  expect(second.sent).toMatchObject([{ ids: ["one", "two"], behavior: "steer" }]);
  await second.delivery.close();
});

test("a prompt sent after a restart runs alone, clears the hold, and delivers held messages after the turn ends", async () => {
  const home = await createHome();
  const first = openDaemon(home, { running: true });
  await queue(first.delivery, "held");
  await first.stop();
  await first.delivery.close();

  let prompt: AgentPromptInput = "";
  const second = openDaemon(home, { running: true });
  await second.delivery.start();
  await second.delivery.sendDirect(
    { recipientId: "parent", prompt: "continue", messageId: "next" },
    async (joined) => {
      prompt = joined.prompt;
      return { disposition: "turn_started" as const, started: Promise.resolve() };
    },
  );
  await second.settle();
  expect(prompt).toBe("continue");
  expect(await second.saved("parent")).toEqual([{ id: "held", state: "queued", held: false }]);
  expect(second.ids()).toEqual([]);

  await second.endTurn();
  expect(second.ids()).toEqual([["held"]]);
  expect(await second.saved("parent")).toEqual([]);
  await second.delivery.close();
});

test("promoting releases the message and everything admitted before it, and nothing after", async () => {
  const daemon = openDaemon(await createHome(), { running: true });
  await queue(daemon.delivery, "one");
  await queue(daemon.delivery, "two");
  await queue(daemon.delivery, "three");

  await expect(daemon.delivery.promote("parent", "two", "interrupt")).resolves.toBe("promoted");
  await daemon.settle();

  expect(daemon.sent).toMatchObject([{ ids: ["one", "two"], behavior: "interrupt" }]);
  expect(await daemon.saved("parent")).toMatchObject([{ id: "three", state: "queued" }]);
  await expect(daemon.delivery.promote("parent", "one", "steer")).resolves.toBe("not_found");
  await daemon.delivery.close();
});

test("a withdrawn message is never sent, in this daemon or after a restart", async () => {
  const home = await createHome();
  const first = openDaemon(home, { running: true });
  const live = await queue(first.delivery, "live");
  await queue(first.delivery, "restored");
  await queue(first.delivery, "kept");
  const changes: string[] = [];
  first.delivery.onChange((recipientId) => changes.push(recipientId));

  await expect(first.delivery.withdraw("parent", "live")).resolves.toMatchObject({
    status: "withdrawn",
  });
  await expect(live.dispatched).rejects.toMatchObject({ name: "AbortError" });
  expect(first.withdrawn).toEqual(["live"]);
  expect(changes).toContain("parent");
  await first.delivery.close();

  const second = openDaemon(home, { running: true });
  await second.delivery.start();
  await expect(second.delivery.withdraw("parent", "restored")).resolves.toMatchObject({
    status: "withdrawn",
  });
  expect(second.withdrawn).toEqual(["restored"]);
  await second.endTurn();
  expect(second.ids()).toEqual([["kept"]]);
  await second.delivery.close();
});

test("a message the provider is receiving can no longer be withdrawn or promoted", async () => {
  const daemon = openDaemon(await createHome(), { neverAnswers: true });
  await queue(daemon.delivery, "going", { activeTurnBehavior: "steer" });
  await daemon.settle();

  await expect(daemon.delivery.withdraw("parent", "going")).resolves.toEqual({
    status: "already_dispatching",
  });
  await expect(daemon.delivery.promote("parent", "going", "interrupt")).resolves.toBe(
    "already_dispatching",
  );
  expect(daemon.withdrawn).toEqual([]);
});

test("clearing a recipient drops its queue and rejects whoever is waiting on it", async () => {
  const daemon = openDaemon(await createHome(), { running: true });
  const receipt = await queue(daemon.delivery, "report");
  await queue(daemon.delivery, "other", { recipientId: "sibling" });

  await daemon.delivery.clearRecipient("parent");

  await expect(receipt.dispatched).rejects.toMatchObject({ name: "AbortError" });
  expect(daemon.withdrawn).toEqual(["report"]);
  expect(daemon.delivery.hasPending("parent")).toBe(false);
  expect(await daemon.saved("parent")).toEqual([]);
  expect(await daemon.saved("sibling")).toMatchObject([{ id: "other" }]);
  await daemon.delivery.close();
});

test("startup drops what a deleted agent, or an archived one it may not reopen, had queued", async () => {
  const home = await createHome();
  const first = openDaemon(home, { running: true });
  await queue(first.delivery, "gone", { recipientId: "deleted" });
  await queue(first.delivery, "silent", { recipientId: "archived", unarchive: false });
  await queue(first.delivery, "reopens", { recipientId: "archived" });
  await first.delivery.close();

  const second = openDaemon(home, {
    running: true,
    status: { deleted: "deleted", archived: "archived" },
  });
  await second.delivery.start();

  expect(second.withdrawn.sort()).toEqual(["gone", "silent"]);
  expect(await second.saved("deleted")).toEqual([]);
  expect(await second.saved("archived")).toMatchObject([{ id: "reopens" }]);
  await second.delivery.close();
});

test("a provider that refuses to start the turn leaves the queue held, not retried", async () => {
  let refuse = true;
  const daemon = openDaemon(await createHome(), { refuseStart: () => refuse });
  const receipt = await queue(daemon.delivery, "report", { activeTurnBehavior: "steer" });
  await daemon.settle();
  await daemon.tick();
  await daemon.endTurn();

  expect(await daemon.saved("parent")).toEqual([{ id: "report", state: "queued", held: true }]);
  expect(daemon.errors).toHaveLength(1);
  // A caller waiting for the recipient is not left waiting for a held message.
  await daemon.delivery.waitForDispatch("parent", new AbortController().signal);

  refuse = false;
  await daemon.delivery.promote("parent", "report", "steer");
  await expect(receipt.dispatched).resolves.toBe("turn_started");
  await daemon.delivery.close();
});

test("a message that cannot be read is dropped instead of blocking the ones behind it", async () => {
  const daemon = openDaemon(await createHome(), { running: true });
  const broken = await queue(daemon.delivery, "broken", {
    attachments: [
      {
        type: "uploaded_file",
        role: "image",
        id: "upload_missing",
        fileName: "missing.png",
        mimeType: "image/png",
        size: 1,
        path: "/nowhere/missing.png",
      },
    ],
  });
  await queue(daemon.delivery, "fine");

  await daemon.endTurn();
  await daemon.tick();

  await expect(broken.dispatched).rejects.toThrow("Uploaded image");
  expect(daemon.ids()).toEqual([["fine"]]);
  expect(await daemon.saved("parent")).toEqual([]);
  await daemon.delivery.close();
});

test("splitting an urgent release persists the urgency downgrade so a restart waits for the resumed turn", async () => {
  const home = await createHome();
  const first = openDaemon(home, { running: true });
  const planned = await queue(first.delivery, "plan-1", {
    sessionMode: "plan",
    activeTurnBehavior: "queue",
  });
  await queue(first.delivery, "direct-1", {
    sessionMode: "bypassPermissions",
    activeTurnBehavior: "interrupt",
  });
  await expect(planned.dispatched).resolves.toBe("turn_started");
  await first.settle();

  expect(first.sent.map(({ ids }) => ids)).toEqual([["plan-1"]]);
  expect(await first.delivery.list("parent")).toMatchObject({
    held: false,
    items: [{ id: "direct-1", urgency: null, state: "queued" }],
  });
  await first.delivery.close();

  // After restart while the first group's turn is running, direct-1 must NOT interrupt it.
  await expect(access(join(home, "agent-queues"))).rejects.toMatchObject({ code: "ENOENT" });
  const second = openDaemon(home, { running: true });
  await second.delivery.start();
  await second.settle();
  expect(second.sent).toEqual([]);

  await second.endTurn();
  expect(second.sent.map(({ ids }) => ids)).toEqual([["direct-1"]]);
  await second.delivery.close();
});

test("restored agent-notification source in SQLite still excludes finish notices from non-notification pending work", async () => {
  const home = await createHome();
  const first = openDaemon(home, { running: true });
  await queue(first.delivery, "notice-1", {
    source: { kind: "agent-notification", agentId: "child-1", event: "finished" },
    activeTurnBehavior: "queue",
  });
  await first.settle();
  await first.delivery.close();

  const second = openDaemon(home, { running: true });
  let resolveResume!: () => void;
  const resume = new Promise<void>((resolve) => {
    resolveResume = resolve;
  });
  await second.delivery.start({ waitForResume: () => resume });
  expect(second.delivery.hasPending("parent")).toBe(true);
  expect(second.delivery.hasPending("parent", { includeNotifications: false })).toBe(false);

  // Adding a persisted peer message alongside or in another inbox marks non-notification work as pending across restart too.
  await queue(second.delivery, "peer-after-restart", {
    recipientId: "other",
    activeTurnBehavior: "queue",
  });
  await second.settle();
  await second.delivery.close();

  const third = openDaemon(home, { running: true });
  await third.delivery.start();
  expect(third.delivery.hasPending("parent", { includeNotifications: false })).toBe(false);
  expect(third.delivery.hasPending("other", { includeNotifications: false })).toBe(true);

  resolveResume();
  await third.delivery.close();
});

const PROVIDER_MODES = new Set(["default", "plan", "bypassPermissions"]);

/**
 * A daemon with a real agent manager, so the queue's dispatch sets the session mode as it does in
 * production. The recipient's provider refuses a mode it does not have, as Claude does.
 */
async function openDaemonWithAgent(options: { running?: boolean } = {}) {
  const paseoHome = await createHome();
  const logger = createTestLogger();
  /** The message ids in the order the recipient's provider read them. */
  const received: string[] = [];
  /** For each sender on this host, the ids of the messages it was told were not delivered. */
  const told: Record<string, string[]> = { S1: [], S2: [] };
  let finishTurn!: () => void;
  const turnHeld = new Promise<void>((resolve) => {
    finishTurn = resolve;
  });
  const read = (prompt: AgentPromptInput, agentName?: string | null) => {
    const messages = parseAgentMessages(String(prompt));
    if (!agentName || !told[agentName]) {
      received.push(...(messages?.map((message) => message.id) ?? [String(prompt)]));
      return;
    }
    for (const message of messages ?? []) {
      if (message.source?.kind !== "agent-notification") continue;
      told[agentName].push(message.text.match(/Message id: (\S+?)\./)![1]!);
    }
  };
  const agentStorage = new AgentStorage(join(paseoHome, "agents"), logger);
  const agentManager = new AgentManager({
    clients: {
      claude: createTestAgentClient("claude", {
        settableModeIds: [...PROVIDER_MODES],
        beforeSetMode: async (modeId) => {
          if (!PROVIDER_MODES.has(modeId)) {
            throw new Error(`Invalid mode '${modeId}' for Claude provider`);
          }
        },
        onStartTurn: (prompt, config) => read(prompt, config.title),
        steerActiveTurn: async (prompt) => {
          read(prompt);
          return { status: "accepted" };
        },
        beforeTurnComplete: async (prompt) => {
          if (prompt === "busy") await turnHeld;
        },
      }),
    },
    registry: agentStorage,
    logger,
  });
  const { id: recipientId } = await agentManager.createAgent(
    { provider: "claude", cwd: paseoHome, modeId: "default" },
    undefined,
    { workspaceId: undefined },
  );
  expect(agentManager.getAgent(recipientId)?.availableModes).not.toEqual([]);
  const senders: Record<string, string> = {};
  for (const name of Object.keys(told)) {
    const agent = await agentManager.createAgent(
      { provider: "claude", cwd: paseoHome, title: name },
      undefined,
      { workspaceId: undefined },
    );
    senders[name] = agent.id;
  }
  if (options.running) {
    const turn = agentManager.streamAgent(recipientId, "busy");
    void (async () => {
      for await (const _event of turn) {
        // Drain the running turn.
      }
    })();
    await agentManager.waitForAgentRunStart(recipientId);
    received.length = 0;
  }

  const store = createSqliteAgentMessageQueueStore(openQueueDatabase(paseoHome));
  const timers = new Set<() => void>();
  const delivery = createTestAgentMessages({
    agentManager,
    agentStorage,
    logger,
    store,
    schedule: (_delayMs, callback) => {
      timers.add(callback);
      return () => timers.delete(callback);
    },
  });
  onTestFinished(async () => {
    finishTurn();
    await delivery.close();
    for (const id of [recipientId, ...Object.values(senders)]) await agentManager.closeAgent(id);
  });
  const tick = () => {
    const due = Array.from(timers);
    timers.clear();
    for (const callback of due) callback();
  };

  return {
    agentManager,
    tick,
    delivery,
    store,
    recipientId,
    received,
    finishTurn,
    /** An agent message from `name`, who is a live agent on this host if it is in `told`. */
    from(name: string): AgentPromptSource {
      return { kind: "agent-message", agentId: senders[name] ?? name };
    },
    /** A message saved by the previous daemon, held after its dispatch failed. */
    async saveHeld(id: string, source: AgentPromptSource | null, sessionMode?: string) {
      await store.enqueue({
        recipientId,
        id,
        enqueuedAt: new Date().toISOString(),
        text: id,
        attachments: [],
        source,
        sessionMode,
        unarchive: true,
        clearPendingPermissions: false,
        urgency: null,
        held: true,
      });
    },
    send(
      id: string,
      source: AgentPromptSource,
      activeTurnBehavior: "queue" | "steer" = "queue",
      sessionMode?: string,
    ) {
      return delivery.enqueue({
        recipientId,
        messageId: id,
        source,
        text: id,
        activeTurnBehavior,
        sessionMode,
      });
    },
    /** What the daemon shows about the recipient. */
    async recipientState() {
      await agentManager.flush();
      const agent = agentManager.getAgent(recipientId)!;
      return {
        lifecycle: agent.lifecycle,
        mode: agent.currentModeId,
        attention: agent.attention,
        record: await agentStorage.get(recipientId),
      };
    },
    /** Every quiet window comes due, until the queue is held or at most `waiting` remain. */
    async drain(waiting = 0) {
      await vi.waitFor(async () => {
        tick();
        const { held, items } = await delivery.list(recipientId);
        expect(held || items.length <= waiting).toBe(true);
      });
    },
    async outcome() {
      const { held, items } = await delivery.list(recipientId);
      return { received, queued: items.map((item) => item.id), held };
    },
    /** Resolves once each sender's provider has read exactly these undelivered notices. */
    async expectTold(expected: Record<string, string[]>) {
      await vi.waitFor(() => {
        tick();
        expect(told).toEqual(expected);
      });
    },
  };
}

test("a message with a mode the recipient cannot use does not block the messages behind it while the recipient is idle", async () => {
  const daemon = await openDaemonWithAgent();
  await daemon.saveHeld("B", daemon.from("S1"), "foreground");
  await daemon.saveHeld("G1", daemon.from("S2"));
  await daemon.saveHeld("G2", daemon.from("S3"));
  await daemon.saveHeld("G3", null);
  await daemon.delivery.start();

  await daemon.send("G4", daemon.from("S2"));
  await daemon.drain();

  expect(await daemon.outcome()).toEqual({
    received: ["G1", "G2", "G3", "G4"],
    queued: [],
    held: false,
  });
  await daemon.expectTold({ S1: ["B"], S2: [] });
});

test("a message with a mode the recipient cannot use does not block the messages behind it while the recipient is running", async () => {
  const daemon = await openDaemonWithAgent({ running: true });
  await daemon.saveHeld("B", daemon.from("S1"), "foreground");
  await daemon.saveHeld("G1", daemon.from("S2"));
  await daemon.saveHeld("G2", daemon.from("S3"));
  await daemon.saveHeld("G3", null);
  await daemon.delivery.start();

  await daemon.send("G4", daemon.from("S2"), "steer");
  await daemon.drain(1);

  // An agent steer never takes a person's queued message into the running turn.
  expect(await daemon.outcome()).toEqual({
    received: ["G1", "G2", "G4"],
    queued: ["G3"],
    held: false,
  });

  daemon.finishTurn();
  await daemon.drain();

  expect(await daemon.outcome()).toEqual({
    received: ["G1", "G2", "G4", "G3"],
    queued: [],
    held: false,
  });
  await daemon.expectTold({ S1: ["B"], S2: [] });
});

test("several messages with modes the recipient cannot use all leave after one reopen", async () => {
  const daemon = await openDaemonWithAgent();
  await daemon.saveHeld("B1", daemon.from("S1"), "foreground");
  await daemon.saveHeld("B2", daemon.from("S2"), "background");
  await daemon.saveHeld("G1", daemon.from("S3"));
  await daemon.saveHeld("G2", null);
  await daemon.delivery.start();

  await daemon.send("G3", daemon.from("S3"));
  await daemon.drain();

  expect(await daemon.outcome()).toEqual({
    received: ["G1", "G2", "G3"],
    queued: [],
    held: false,
  });
  await daemon.expectTold({ S1: ["B1"], S2: ["B2"] });
});

test("a message that cannot be delivered changes nothing about its recipient", async () => {
  const daemon = await openDaemonWithAgent();
  const before = await daemon.recipientState();
  await daemon.saveHeld("B", daemon.from("S1"), "foreground");
  await daemon.delivery.start();

  await daemon.send("B2", daemon.from("S2"), "queue", "background");
  await daemon.drain();

  await daemon.expectTold({ S1: ["B"], S2: ["B2"] });
  expect(await daemon.outcome()).toEqual({ received: [], queued: [], held: false });
  expect(await daemon.recipientState()).toEqual(before);
});

/** A message only the send that leaves an archived agent alone makes: from a person, never unarchiving. */
const kept = { source: undefined, unarchive: false };

/** A running recipient with one kept message and one agent's message waiting. */
async function openWithKeptAndOther() {
  const status: Record<string, "active" | "archived"> = {};
  const daemon = openDaemon(await createHome(), { running: true, status });
  await queue(daemon.delivery, "answer", kept);
  await queue(daemon.delivery, "report");
  return { ...daemon, status };
}

test("archiving a recipient deletes its other messages and parks the kept ones without announcing them", async () => {
  const daemon = await openWithKeptAndOther();
  await daemon.stop();

  daemon.status.parent = "archived";
  await daemon.delivery.archiveRecipient("parent");
  await daemon.tick();

  expect(await daemon.saved("parent")).toEqual([{ id: "answer", state: "queued", held: false }]);
  expect(await daemon.delivery.list("parent")).toMatchObject({ held: false });
  expect(daemon.withdrawn).toEqual(["report"]);
  expect(daemon.delivery.hasPending("parent")).toBe(false);
  expect(daemon.sent).toEqual([]);
  await daemon.delivery.close();
});

test("a wait for a parked message ends without its delivery", async () => {
  const daemon = openDaemon(await createHome(), { running: true });
  await queue(daemon.delivery, "answer", kept);
  const waiting = daemon.delivery.waitForDispatch("parent", new AbortController().signal);

  await daemon.delivery.archiveRecipient("parent");

  await expect(waiting).resolves.toBeUndefined();
  await daemon.delivery.close();
});

test("resuming a recipient twice sends its parked message once", async () => {
  const daemon = await openWithKeptAndOther();
  await daemon.delivery.archiveRecipient("parent");
  await daemon.endTurn();

  daemon.delivery.resumeRecipient("parent");
  daemon.delivery.resumeRecipient("parent");
  await daemon.settle();
  await daemon.tick();
  await daemon.endTurn();
  await daemon.tick();

  expect(daemon.ids()).toEqual([["answer"]]);
  expect(await daemon.saved("parent")).toEqual([]);
  await daemon.delivery.close();
});

test("parked messages count toward the queue limit, and deleting the recipient deletes them", async () => {
  const daemon = openDaemon(await createHome(), { running: true });
  for (let index = 0; index < MAX_AGENT_QUEUE_DEPTH; index++)
    await queue(daemon.delivery, `m${index}`, kept);
  await daemon.delivery.archiveRecipient("parent");

  await expect(queue(daemon.delivery, "overflow")).rejects.toThrow(
    `already has ${MAX_AGENT_QUEUE_DEPTH} queued messages`,
  );
  await daemon.delivery.clearRecipient("parent");
  expect(await daemon.saved("parent")).toEqual([]);
  await daemon.delivery.close();
});

test("a restart neither deletes nor sends the kept message of an archived recipient", async () => {
  const home = await createHome();
  const first = openDaemon(home, { running: true });
  await queue(first.delivery, "answer", kept);
  await queue(first.delivery, "report", { unarchive: false });
  await first.delivery.close();

  const second = openDaemon(home, { status: { parent: "archived" } });
  await second.delivery.start();
  await second.settle();
  await second.tick();

  expect(second.sent).toEqual([]);
  expect(second.withdrawn).toEqual(["report"]);
  expect(await second.saved("parent")).toEqual([{ id: "answer", state: "queued", held: false }]);
  await second.delivery.close();
});

test("a kept message and another one leave as two prompts", async () => {
  const daemon = await openWithKeptAndOther();
  await daemon.endTurn();
  await daemon.tick();
  await daemon.endTurn();
  await daemon.tick();

  expect(daemon.ids()).toEqual([["answer"], ["report"]]);
  await daemon.delivery.close();
});

test("after the recipient is back, a Stop holds its kept and its other message alike", async () => {
  const daemon = openDaemon(await createHome(), { running: true });
  await queue(daemon.delivery, "answer", kept);
  await daemon.delivery.archiveRecipient("parent");
  daemon.delivery.resumeRecipient("parent");
  await daemon.settle();
  await queue(daemon.delivery, "report");

  await daemon.stop();

  expect(await daemon.saved("parent")).toEqual([
    { id: "answer", state: "queued", held: true },
    { id: "report", state: "queued", held: true },
  ]);
  await daemon.delivery.close();
});

test("a finish notice to an archived agent is still dropped", async () => {
  const { agentManager, delivery, recipientId, received, tick } = await openDaemonWithAgent();
  await agentManager.archiveAgent(recipientId);

  const receipt = await delivery.enqueue({
    recipientId,
    source: { kind: "agent-notification", agentId: "child", event: "finished" },
    text: "Child finished",
    unarchive: false,
  });
  await tick();
  await receipt.dispatched;

  await expect.poll(() => delivery.list(recipientId)).toEqual({ held: false, items: [] });
  expect(received).toEqual([]);
});
