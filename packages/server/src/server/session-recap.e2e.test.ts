import { expect, test } from "vitest";
import type { AgentLatestRecap, SessionOutboundMessage } from "./messages.js";
import { DaemonClient } from "./test-utils/daemon-client.js";
import { createTestPaseoDaemon } from "./test-utils/paseo-daemon.js";

const RECAP: AgentLatestRecap = {
  text: "Wiring the recap row. Next, run the app tests.",
  provider: "claude",
  model: "haiku",
  modelLabel: "Haiku 5.5",
  createdAt: "2026-12-10T10:00:00.000Z",
  afterSeq: 4,
  epoch: "epoch-1",
};

test("the latest recap reaches clients that declare the capability and no older client", async () => {
  const daemon = await createTestPaseoDaemon({ mcpEnabled: false });
  const url = `ws://127.0.0.1:${daemon.port}/ws`;
  const capable = new DaemonClient({ url });
  const legacy = new DaemonClient({ url, capabilities: { session_recap: false } });
  try {
    await Promise.all([capable.connect(), legacy.connect()]);
    const agent = await capable.createAgent({ provider: "codex", cwd: daemon.staticDir });
    await Promise.all([
      capable.fetchAgents({ subscribe: {} }),
      legacy.fetchAgents({ subscribe: {} }),
    ]);
    const capableUpdates: SessionOutboundMessage[] = [];
    const legacyUpdates: SessionOutboundMessage[] = [];
    capable.subscribeRawMessages((message) => capableUpdates.push(message));
    legacy.subscribeRawMessages((message) => legacyUpdates.push(message));

    expect((await capable.fetchAgent(agent.id))?.agent.latestRecap).toBeUndefined();
    await daemon.daemon.agentManager.setLatestRecap(agent.id, RECAP);

    const carriesRecap = (message: SessionOutboundMessage) =>
      message.type === "agent_update" &&
      message.payload.kind === "upsert" &&
      message.payload.agent.id === agent.id &&
      message.payload.agent.latestRecap !== undefined;
    await expect.poll(() => capableUpdates.some(carriesRecap)).toBe(true);
    expect((await capable.fetchAgent(agent.id))?.agent.latestRecap).toEqual(RECAP);

    expect((await legacy.fetchAgent(agent.id))?.agent.latestRecap).toBeUndefined();
    expect(legacyUpdates.some(carriesRecap)).toBe(false);
  } finally {
    await Promise.all([capable.close(), legacy.close()]);
    await daemon.close();
  }
}, 60_000);
