import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { expect, onTestFinished, test, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { createTestLogger } from "../../test-utils/test-logger.js";
import {
  agentMessageQueueSchema,
  createSqliteAgentMessageQueueStore,
} from "../agent/agent-messages/index.js";
import { openDaemonDatabase } from "../database/index.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { createTestPaseoDaemon } from "../test-utils/paseo-daemon.js";

const COMMAND = "/goal pause";
const CLI = fileURLToPath(new URL("../../../../cli/src/index.ts", import.meta.url));

/** A named point at which the test stops the daemon until it says otherwise. */
function createGate() {
  const reached = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  return {
    reached: reached.promise,
    release: released.resolve,
    async pass() {
      reached.resolve();
      await released.promise;
    },
  };
}

type Gate = ReturnType<typeof createGate>;
type AsyncMethods = Record<string, (...args: unknown[]) => Promise<unknown>>;

/** The next call of `name` waits at the gate before it runs. */
function holdNextCall(target: object, name: string): Gate {
  const methods = target as AsyncMethods;
  const original = methods[name]!.bind(target);
  const gate = createGate();
  vi.spyOn(methods, name).mockImplementationOnce(async (...args) => {
    await gate.pass();
    return original(...args);
  });
  return gate;
}

async function createRoot(): Promise<string> {
  const artifacts = path.resolve(".artifacts");
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(path.join(artifacts, "send-without-unarchive-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function openDaemon(root: string) {
  /** The prompts the provider started a turn with, in order. */
  const turns: string[] = [];
  const commands: string[] = [];
  const interrupts: string[] = [];
  /** Turns that run until the test or a Stop ends them. */
  const heldTurns = new Map<string, Gate>();
  const hooks: { resume?: Gate } = {};
  const provider = createTestAgentClient("codex", {
    onStartTurn: (prompt) => {
      turns.push(String(prompt));
    },
    beforeTurnComplete: async (prompt) => {
      await heldTurns.get(String(prompt))?.pass();
    },
    onInterrupt: () => {
      interrupts.push("turn");
      for (const gate of heldTurns.values()) gate.release();
    },
    beforeResumeSession: async () => {
      await hooks.resume?.pass();
    },
    tryHandleOutOfBand: (prompt) =>
      prompt === COMMAND
        ? {
            run: async () => {
              commands.push(COMMAND);
            },
          }
        : null,
  });
  const daemon = await createTestPaseoDaemon({
    paseoHomeRoot: path.join(root, "home"),
    staticDir: path.join(root, "static"),
    agentClients: { codex: provider },
    pluginsEnabled: false,
    mcpEnabled: true,
    cleanup: false,
  });
  const clients: DaemonClient[] = [];
  async function connect() {
    const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
    clients.push(client);
    await client.connect();
    await client.fetchAgents({ subscribe: {} });
    return client;
  }
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    for (const gate of heldTurns.values()) gate.release();
    hooks.resume?.release();
    await Promise.all(clients.map((client) => client.close()));
    await daemon.close();
  }
  onTestFinished(close);
  const client = await connect();
  const { agentManager, agentStorage } = daemon.daemon;
  const createAgent = (labels?: Record<string, string>, workspaceId?: string) =>
    client.createAgent({ config: { provider: "codex", cwd: root }, labels, workspaceId });
  const isArchived = async (id: string) => Boolean((await agentStorage.get(id))?.archivedAt);
  // The wire refuses an archived agent's queue, so read what the daemon saved.
  const database = openDaemonDatabase({
    path: path.join(daemon.paseoHome, "paseo.db"),
    modules: [agentMessageQueueSchema],
    logger: createTestLogger(),
  });
  const store = createSqliteAgentMessageQueueStore(database);
  onTestFinished(() => database.close());
  const queued = async (id: string) =>
    (await store.listByRecipient(id)).map(({ text, state, held }) => ({ text, state, held }));
  const turnsOf = (text: string) => turns.filter((turn) => turn === text).length;
  /** Starts a turn that runs until it is stopped. */
  async function keepBusy(id: string) {
    const gate = createGate();
    heldTurns.set("work", gate);
    await client.sendMessage(id, "work");
    await gate.reached;
  }
  const send = (id: string, text = "answer", messageId?: string, sessionMode?: string) =>
    client.sendAgentMessage(id, text, {
      activeTurnBehavior: "queue",
      unarchive: false,
      messageId,
      sessionMode,
    });
  /** Waits until the message is delivered and nothing is left to send. */
  async function expectDeliveredOnce(id: string, text = "answer") {
    await expect.poll(() => turnsOf(text), { timeout: 10_000 }).toBe(1);
    await expect.poll(() => queued(id), { timeout: 10_000 }).toEqual([]);
    expect(turnsOf(text)).toBe(1);
  }
  /** Waits until the message is back in the queue of an archived agent, unsent. */
  async function expectParked(id: string, text = "answer") {
    await expect
      .poll(() => queued(id), { timeout: 10_000 })
      .toEqual([{ text, state: "queued", held: false }]);
    expect(await isArchived(id)).toBe(true);
    expect(turnsOf(text)).toBe(0);
  }
  return {
    daemon,
    client,
    connect,
    close,
    agentManager,
    agentStorage,
    turns,
    commands,
    interrupts,
    heldTurns,
    hooks,
    createAgent,
    isArchived,
    queued,
    turnsOf,
    keepBusy,
    send,
    expectDeliveredOnce,
    expectParked,
    unarchive: (id: string) => agentManager.unarchiveSnapshot(id),
  };
}

type Daemon = Awaited<ReturnType<typeof openDaemon>>;

/** The archive of `id` waits inside the agent's lifecycle lane, at the save of its record. */
function holdArchiveSave(daemon: Daemon, id: string): Gate {
  const upsert = daemon.agentStorage.upsert.bind(daemon.agentStorage);
  const gate = createGate();
  vi.spyOn(daemon.agentStorage, "upsert").mockImplementation(async (record) => {
    if (record.id === id && record.archivedAt) await gate.pass();
    return upsert(record);
  });
  return gate;
}

test("a send that leaves an archived agent alone is refused and saves nothing", async () => {
  const daemon = await openDaemon(await createRoot());
  const agent = await daemon.createAgent();
  await daemon.client.archiveAgent(agent.id);

  await expect(daemon.send(agent.id)).rejects.toMatchObject({ code: "agent_archived" });

  expect(await daemon.isArchived(agent.id)).toBe(true);
  expect(await daemon.queued(agent.id)).toEqual([]);
  expect(daemon.turns).toEqual([]);
});

/** The three routes by which an archive reaches an agent's record. */
const archiveRoutes = {
  "a client": async (daemon: Daemon) => {
    const { id } = await daemon.createAgent();
    return { id, target: id };
  },
  "its parent": async (daemon: Daemon) => {
    const parent = await daemon.createAgent();
    const child = await daemon.createAgent(
      { [PARENT_AGENT_ID_LABEL]: parent.id },
      parent.workspaceId,
    );
    return { id: child.id, target: parent.id };
  },
  "a client, of a stored agent with no runtime": async (daemon: Daemon) => {
    const { id } = await daemon.createAgent();
    await daemon.agentManager.closeAgent(id);
    return { id, target: id };
  },
};
const routeNames = Object.keys(archiveRoutes) as Array<keyof typeof archiveRoutes>;

test.each(routeNames)("an archive by %s that came first refuses the send", async (route) => {
  const daemon = await openDaemon(await createRoot());
  const { id, target } = await archiveRoutes[route](daemon);
  const archiver = await daemon.connect();
  const gate = holdArchiveSave(daemon, id);
  const archive = archiver.archiveAgent(target);
  await gate.reached;

  const refused = expect(daemon.send(id)).rejects.toMatchObject({ code: "agent_archived" });
  await daemon.client.fetchAgents();
  gate.release();
  await Promise.all([archive, refused]);

  expect(await daemon.queued(id)).toEqual([]);
  expect(daemon.turnsOf("answer")).toBe(0);
});

test.each(routeNames)("a send that came first is saved before an archive by %s", async (route) => {
  const daemon = await openDaemon(await createRoot());
  const { id, target } = await archiveRoutes[route](daemon);
  const archiver = await daemon.connect();
  const runUnlessArchived = daemon.agentManager.runUnlessArchived.bind(daemon.agentManager);
  const gate = createGate();
  vi.spyOn(daemon.agentManager, "runUnlessArchived").mockImplementationOnce((agentId, action) =>
    runUnlessArchived(agentId, async () => {
      await gate.pass();
      return action();
    }),
  );
  const sent = daemon.send(id);
  await gate.reached;

  const archive = archiver.archiveAgent(target);
  await archiver.fetchAgents();
  gate.release();

  await expect(sent).resolves.toMatchObject({ deliveryStatus: "queued" });
  await archive;
  await daemon.expectParked(id);
});

/** Every point where a dispatch waits between reading the record and starting the turn. */
const dispatchSteps: Array<{ step: string; text: string; sessionMode?: string }> = [
  { step: "loading the agent", text: "answer" },
  { step: "setAgentMode", text: "answer", sessionMode: "full-access" },
  { step: "reloadStalePluginSession", text: "answer" },
  { step: "settleOpenRewind", text: "answer" },
  { step: "maybeAttachEmptySegmentHandoff", text: "answer" },
  { step: "snapshotForTurnStart", text: "answer" },
  { step: "snapshotForTurnStart", text: COMMAND },
];

test.each(dispatchSteps)(
  "an archive while the dispatch waits at $step starts no turn and keeps the message $text",
  async ({ step, text, sessionMode }) => {
    const daemon = await openDaemon(await createRoot());
    const { id } = await daemon.createAgent();
    let gate: Gate;
    if (step === "loading the agent") {
      await daemon.agentManager.closeAgent(id);
      gate = daemon.hooks.resume = createGate();
    } else {
      gate = holdNextCall(daemon.agentManager, step);
    }
    await daemon.send(id, text, undefined, sessionMode);
    await gate.reached;

    const archive = daemon.agentManager.archiveAgent(id);
    await new Promise((resolve) => setImmediate(resolve));
    gate.release();
    await archive;
    daemon.hooks.resume = undefined;

    await daemon.expectParked(id, text);
    await daemon.unarchive(id);
    await daemon.expectDeliveredOnce(id, text);
    expect(daemon.commands).toEqual([]);
  },
);

test("an archive under way and a dispatch that waits to load the agent both end", async () => {
  const daemon = await openDaemon(await createRoot());
  const { id } = await daemon.createAgent();
  await daemon.agentManager.closeAgent(id);
  const load = holdNextCall(daemon.agentManager, "resumeAgentFromPersistence");
  await daemon.send(id);
  await load.reached;
  const save = holdArchiveSave(daemon, id);
  const archive = daemon.client.archiveAgent(id);
  await save.reached;

  // The load now waits for the lane the archive holds.
  load.release();
  await new Promise((resolve) => setImmediate(resolve));
  save.release();
  await archive;

  await daemon.expectParked(id);
  await daemon.unarchive(id);
  await daemon.expectDeliveredOnce(id);
});

test("an archive after the turn started stops it like any turn and sends nothing again", async () => {
  const daemon = await openDaemon(await createRoot());
  const { id } = await daemon.createAgent();
  const turn = createGate();
  daemon.heldTurns.set("answer", turn);
  await daemon.send(id);
  await turn.reached;
  await expect.poll(() => daemon.queued(id)).toEqual([]);

  await daemon.client.archiveAgent(id);
  expect(daemon.interrupts).toEqual(["turn"]);
  await daemon.unarchive(id);

  await daemon.expectDeliveredOnce(id);
});

test("the same message id is one turn, also after a daemon restart", async () => {
  const root = await createRoot();
  const first = await openDaemon(root);
  const { id } = await first.createAgent();
  const messageId = randomUUID();
  await first.send(id, "answer", messageId);
  await first.send(id, "answer", messageId);
  await first.expectDeliveredOnce(id);
  await first.client.waitForFinish(id, 10_000);
  await first.close();

  const second = await openDaemon(root);
  await second.send(id, "answer", messageId);

  expect(await second.queued(id)).toEqual([]);
  expect(second.turnsOf("answer")).toBe(0);
});

/** Each way an agent is archived while an answer Paseo took waits for its turn to end. */
const waitingArchives: Record<string, (daemon: Daemon) => Promise<string>> = {
  "a client": async (daemon) => {
    const { id } = await daemon.createAgent();
    await daemon.keepBusy(id);
    await daemon.send(id);
    await daemon.client.archiveAgent(id);
    return id;
  },
  "the MCP tool": async (daemon) => {
    const { id } = await daemon.createAgent();
    await daemon.keepBusy(id);
    await daemon.send(id);
    const mcp = new Client({ name: "send-without-unarchive", version: "1.0.0" });
    await mcp.connect(
      new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${daemon.daemon.port}/mcp/agents`),
      ),
    );
    await mcp.callTool({ name: "archive_agent", arguments: { agentId: id } });
    await mcp.close();
    return id;
  },
  "its parent": async (daemon) => {
    const parent = await daemon.createAgent();
    const child = await daemon.createAgent(
      { [PARENT_AGENT_ID_LABEL]: parent.id },
      parent.workspaceId,
    );
    await daemon.keepBusy(child.id);
    await daemon.send(child.id);
    await daemon.client.archiveAgent(parent.id);
    return child.id;
  },
  "its workspace": async (daemon) => {
    const agent = await daemon.createAgent();
    await daemon.keepBusy(agent.id);
    await daemon.send(agent.id);
    await daemon.client.archiveWorkspace(agent.workspaceId!);
    return agent.id;
  },
  "a client after a Stop, with no runtime left": async (daemon) => {
    const { id } = await daemon.createAgent();
    await daemon.keepBusy(id);
    await daemon.send(id);
    await daemon.client.cancelAgent(id);
    await daemon.agentManager.closeAgent(id);
    await daemon.client.archiveAgent(id);
    return id;
  },
};

test.each(Object.keys(waitingArchives))(
  "an answer waiting when %s archives the agent goes once the agent is back",
  async (route) => {
    const daemon = await openDaemon(await createRoot());
    const id = await waitingArchives[route]!(daemon);
    await daemon.expectParked(id);

    await daemon.unarchive(id);

    await daemon.expectDeliveredOnce(id);
  },
);

test("an answer kept for an archived agent survives a daemon restart", async () => {
  const root = await createRoot();
  const first = await openDaemon(root);
  const id = await waitingArchives["a client"]!(first);
  await first.expectParked(id);
  await first.close();

  const second = await openDaemon(root);
  await second.expectParked(id);
  await second.unarchive(id);

  await second.expectDeliveredOnce(id);
});

test("deleting an archived agent deletes the answer kept for it", async () => {
  const daemon = await openDaemon(await createRoot());
  const id = await waitingArchives["a client"]!(daemon);
  await daemon.expectParked(id);

  await daemon.client.deleteAgent(id);

  await expect.poll(() => daemon.queued(id), { timeout: 10_000 }).toEqual([]);
  expect(daemon.turnsOf("answer")).toBe(0);
});

test("a person's prompt takes the agent back, runs first, and the kept answer follows once", async () => {
  const daemon = await openDaemon(await createRoot());
  const id = await waitingArchives["a client"]!(daemon);
  await daemon.expectParked(id);

  await daemon.client.sendMessage(id, "hello");

  await daemon.expectDeliveredOnce(id);
  expect(daemon.turns).toEqual(["work", "hello", "answer"]);
});

test.each(["idle", "busy"])(
  "an answer that reads as a command of a %s agent goes to it as a turn",
  async (state) => {
    const daemon = await openDaemon(await createRoot());
    const { id } = await daemon.createAgent();
    if (state === "busy") await daemon.keepBusy(id);

    await daemon.send(id, COMMAND);
    for (const gate of daemon.heldTurns.values()) gate.release();

    await daemon.expectDeliveredOnce(id, COMMAND);
    expect(daemon.commands).toEqual([]);
  },
);

/** Runs the CLI as the Inbox does: from a shell that is no agent's. */
async function runCli(home: string, port: number | null, args: string[]) {
  // Without a host, the CLI looks for the local daemon of its own home.
  const host = port === null ? [] : ["--host", `127.0.0.1:${port}`];
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(PASEO|SLP)_/.test(key)),
  );
  const child = spawn(
    process.execPath,
    ["--import", "tsx", CLI, "send", ...args, "--json", ...host],
    { env: { ...env, HOME: home, PASEO_HOME: path.join(home, ".paseo") } },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += String(chunk)));
  child.stderr.on("data", (chunk) => (stderr += String(chunk)));
  const [exit] = (await once(child, "close")) as [number];
  const output = exit === 0 ? stdout : stderr;
  const start = output.indexOf("{");
  return { exit, json: start < 0 ? null : JSON.parse(output.slice(start)) };
}

/** A host that predates the guard: the same daemon, with the feature left out of its greeting. */
async function openHostWithoutGuard(port: number): Promise<number> {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  const requests: string[] = [];
  server.on("connection", (socket) => {
    const upstream = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const early: string[] = [];
    socket.on("message", (data) => {
      const text = String(data);
      requests.push(text);
      if (upstream.readyState === WebSocket.OPEN) upstream.send(text);
      else early.push(text);
    });
    upstream.on("open", () => early.forEach((text) => upstream.send(text)));
    upstream.on("message", (data, isBinary) => {
      if (isBinary) return socket.send(data);
      socket.send(
        String(data).replace(
          '"agentMessageUnarchiveGuard":true',
          '"agentMessageUnarchiveGuard":false',
        ),
      );
    });
    socket.on("close", () => upstream.close());
  });
  await once(server, "listening");
  onTestFinished(() => {
    for (const socket of server.clients) socket.terminate();
    server.close();
    expect(requests.filter((text) => text.includes("send_agent_message_request"))).toEqual([]);
  });
  const address = server.address();
  if (typeof address !== "object" || !address) throw new Error("The proxy has no port");
  return address.port;
}

test("the CLI reports for each outcome whether Paseo took the message", async () => {
  const root = await createRoot();
  const daemon = await openDaemon(root);
  const { id } = await daemon.createAgent();
  const messageId = randomUUID();
  const inbox = ["--no-wait", "--behavior", "queue", "--no-unarchive", "--message-id", messageId];
  const { port } = daemon.daemon;
  const send = (args: string[], to: number | null = port) => runCli(root, to, args);

  const accepted = await send([...inbox, "--prompt", "answer", id]);
  expect(accepted).toMatchObject({ exit: 0, json: { agentId: id, status: "queued" } });
  await daemon.expectDeliveredOnce(id);
  const again = await send([...inbox, "--prompt", "answer", id]);
  expect(again).toMatchObject({ exit: 0 });
  expect(daemon.turnsOf("answer")).toBe(1);

  const other = await send([...inbox, "--prompt", "another answer", id]);
  expect(other).toMatchObject({ exit: 1, json: { error: { code: "SEND_FAILED" } } });

  await daemon.client.archiveAgent(id);
  const archived = await send(["--no-wait", "--behavior", "queue", "--no-unarchive", id, "late"]);
  expect(archived).toMatchObject({ exit: 1, json: { error: { code: "AGENT_ARCHIVED" } } });
  expect(await daemon.isArchived(id)).toBe(true);

  const unknown = await send([...inbox, "--prompt", "answer", randomUUID()]);
  expect(unknown).toMatchObject({ exit: 1, json: { error: { code: "AGENT_NOT_FOUND" } } });

  const oldHost = await openHostWithoutGuard(port);
  const unsupported = await send([...inbox, "--prompt", "late", id], oldHost);
  expect(unsupported).toMatchObject({
    exit: 1,
    json: { error: { code: "HOST_UPDATE_REQUIRED" } },
  });

  const usage = await send(["--no-wait", "--no-unarchive", id, "late"]);
  expect(usage).toMatchObject({ exit: 1, json: { error: { code: "INVALID_OPTIONS" } } });

  const stopped = await send([...inbox, "--prompt", "answer", id], null);
  expect(stopped).toMatchObject({ exit: 1, json: { error: { code: "DAEMON_NOT_RUNNING" } } });
}, 90_000);
