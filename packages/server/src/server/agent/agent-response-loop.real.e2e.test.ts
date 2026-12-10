import { describe, test, expect, beforeEach, afterEach, beforeAll, afterAll } from "vitest";
import { createServer } from "http";
import { createServer as createSocketServer, type Socket } from "net";
import { execFileSync } from "child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "fs";
import { homedir, tmpdir } from "os";
import path from "path";
import { randomUUID } from "crypto";
import { z } from "zod";
import express from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import {
  generateStructuredAgentResponse,
  StructuredAgentTimeoutError,
} from "./agent-response-loop.js";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import { createAgentMcpServer } from "./mcp-server.js";
import { shutdownProviders } from "./provider-registry.js";
import { ClaudeAgentClient } from "./providers/claude/agent.js";
import { CodexAppServerAgentClient } from "./providers/codex-app-server-agent.js";
import { generateSessionRecap } from "./session-recap-generator.js";
import { isCommandAvailable } from "../../executable-resolution/executable-resolution.js";
import {
  canRunRealProvider,
  createRealProviderClients,
  getRealProviderConfig,
} from "../daemon-e2e/real-provider-test-config.js";
import pino from "pino";

const CODEX_TEST_MODEL = getRealProviderConfig("codex").model;
const CODEX_TEST_THINKING_OPTION_ID = getRealProviderConfig("codex").thinkingOptionId;
const CLAUDE_TEST_MODEL = getRealProviderConfig("claude").model;

interface AgentMcpServerHandle {
  url: string;
  close: () => Promise<void>;
}

async function startAgentMcpServer(logger: pino.Logger): Promise<AgentMcpServerHandle> {
  const app = express();
  app.use(express.json());
  const httpServer = createServer(app);

  const registryDir = mkdtempSync(path.join(tmpdir(), "agent-mcp-registry-"));
  const storagePath = path.join(registryDir, "agents");
  const agentStorage = new AgentStorage(storagePath, logger);
  const agentManager = new AgentManager({
    clients: {},
    registry: agentStorage,
    logger,
  });

  let mcpAllowedHosts: string[] | undefined;
  const agentMcpTransports = new Map<string, StreamableHTTPServerTransport>();

  const createAgentMcpTransport = async (callerAgentId?: string) => {
    const mcpServer = await createAgentMcpServer({
      agentManager,
      agentStorage,
      callerAgentId,
      logger,
    });

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sessionId) => {
        agentMcpTransports.set(sessionId, transport);
      },
      onsessionclosed: (sessionId) => {
        agentMcpTransports.delete(sessionId);
      },
      enableDnsRebindingProtection: true,
      ...(mcpAllowedHosts ? { allowedHosts: mcpAllowedHosts } : {}),
    });

    Object.assign(transport, {
      onclose: () => {
        if (transport.sessionId) {
          agentMcpTransports.delete(transport.sessionId);
        }
      },
      onerror: () => {
        // Ignore errors in test
      },
    });

    await mcpServer.connect(transport);
    return transport;
  };

  const runAgentMcpRequest = async (req: express.Request, res: express.Response): Promise<void> => {
    try {
      const sessionId = req.header("mcp-session-id");
      let transport = sessionId ? agentMcpTransports.get(sessionId) : undefined;

      if (!transport) {
        if (req.method !== "POST") {
          res.status(400).json({
            jsonrpc: "2.0",
            error: { code: -32000, message: "Missing or invalid MCP session" },
            id: null,
          });
          return;
        }

        const body = req.body;
        if (!isInitializeRequest(body)) {
          res.status(400).json({
            jsonrpc: "2.0",
            error: { code: -32600, message: "First request must be initialize" },
            id: null,
          });
          return;
        }

        transport = await createAgentMcpTransport();
      }

      await transport.handleRequest(req, res, req.body);
    } catch {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal MCP server error" },
          id: null,
        });
      }
    }
  };

  const handleAgentMcpRequest: express.RequestHandler = (req, res) => {
    void runAgentMcpRequest(req, res);
  };

  app.post("/mcp/agents", handleAgentMcpRequest);
  app.get("/mcp/agents", handleAgentMcpRequest);
  app.delete("/mcp/agents", handleAgentMcpRequest);

  const port = await new Promise<number>((resolve) => {
    httpServer.listen(0, () => {
      const address = httpServer.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    });
  });

  mcpAllowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  const url = `http://127.0.0.1:${port}/mcp/agents`;

  return {
    url,
    close: async () => {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      rmSync(registryDir, { recursive: true, force: true });
    },
  };
}

describe("getStructuredAgentResponse (e2e)", () => {
  let manager: AgentManager;
  let cwd: string;
  let agentMcpServer: AgentMcpServerHandle;
  let canRunCodex = false;
  let canRunClaude = false;
  const logger = pino({ level: "silent" });

  beforeAll(async () => {
    canRunCodex = await canRunRealProvider("codex");
    canRunClaude = await canRunRealProvider("claude");
    if (!canRunCodex && !canRunClaude) {
      return;
    }
    agentMcpServer = await startAgentMcpServer(logger);
  });

  afterAll(async () => {
    await agentMcpServer?.close();
  });

  beforeEach(async () => {
    cwd = mkdtempSync(path.join(tmpdir(), "agent-response-loop-"));
    manager = new AgentManager({
      clients: createRealProviderClients(["codex", "claude"], logger),
      logger,
    });
  });

  afterEach(async () => {
    rmSync(cwd, { recursive: true, force: true });
    await shutdownProviders(logger);
  }, 60000);

  test("returns schema-valid JSON from a real Codex agent", async (context) => {
    if (!canRunCodex) {
      context.skip();
    }
    const schema = z.object({
      title: z.string(),
      count: z.number(),
    });

    const result = await generateStructuredAgentResponse({
      manager,
      agentConfig: {
        provider: "codex",
        model: CODEX_TEST_MODEL,
        ...(CODEX_TEST_THINKING_OPTION_ID
          ? { thinkingOptionId: CODEX_TEST_THINKING_OPTION_ID }
          : {}),
        cwd,
        title: "Structured Response Test",
      },
      prompt: "Return JSON with a short title and count 2.",
      schema,
      maxRetries: 1,
    });

    expect(result.title.length).toBeGreaterThan(0);
    expect(typeof result.count).toBe("number");
  }, 180000);

  test("returns schema-valid JSON from Claude Haiku", async (context) => {
    if (!canRunClaude) {
      context.skip();
    }
    const schema = z.object({
      message: z.string(),
    });

    let result: { message: string } | null = null;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        result = await generateStructuredAgentResponse({
          manager,
          agentConfig: {
            provider: "claude",
            model: CLAUDE_TEST_MODEL,
            thinkingOptionId: "on",
            cwd,
            title: "Claude Haiku Structured Test",
            internal: true,
          },
          prompt:
            'Respond with exactly this JSON (no markdown, no extra keys, no extra text): {"message":"hello"}',
          schema,
          maxRetries: 6,
        });
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
      }
    }
    if (!result) {
      throw lastError;
    }

    expect(result.message.trim().toLowerCase()).toBe("hello");
  }, 180000);

  test("does not run the project's Claude hooks for an internal Claude agent", async (context) => {
    if (!canRunClaude) {
      context.skip();
    }
    const hookMarker = path.join(cwd, "stop-hook-ran");
    mkdirSync(path.join(cwd, ".claude"));
    writeFileSync(
      path.join(cwd, ".claude", "settings.json"),
      JSON.stringify({
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: `touch '${hookMarker}'` }] }],
        },
      }),
    );

    const result = await generateStructuredAgentResponse({
      manager,
      agentConfig: {
        provider: "claude",
        model: CLAUDE_TEST_MODEL,
        cwd,
        title: "Branch name generator",
        internal: true,
      },
      prompt:
        'Respond with exactly this JSON (no markdown, no extra keys, no extra text): {"message":"hello"}',
      schema: z.object({ message: z.string() }),
      maxRetries: 2,
      persistSession: false,
    });

    expect(result.message.trim().toLowerCase()).toBe("hello");
    expect(existsSync(hookMarker)).toBe(false);
  }, 180000);
});

interface SinkholeHandle {
  port: number;
  close: () => Promise<void>;
}

// Accepts connections and never answers them, reproducing a hung provider
// without depending on the model choosing to request a permission.
async function startSinkhole(): Promise<SinkholeHandle> {
  const sockets = new Set<Socket>();
  const server = createSocketServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
  });
  server.on("error", () => undefined);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  return {
    port: typeof address === "object" && address ? address.port : 0,
    close: async () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function providerCliPids(): Set<string> {
  const out = execFileSync("ps", ["-eo", "pid,ppid,args"], { encoding: "utf8" });
  const pids = new Set<string>();
  for (const line of out.split("\n")) {
    if (!line.includes("--output-format stream-json")) {
      continue;
    }
    const [pid, ppid] = line.trim().split(/\s+/);
    if (pid && ppid === String(process.pid)) {
      pids.add(pid);
    }
  }
  return pids;
}

describe("generateStructuredAgentResponse process cleanup (e2e)", () => {
  const logger = pino({ level: "silent" });
  let cwd: string;
  let claudeInstalled = false;

  beforeAll(async () => {
    claudeInstalled = await isCommandAvailable("claude");
  });

  beforeEach(() => {
    cwd = mkdtempSync(path.join(tmpdir(), "agent-response-loop-stall-"));
  });

  afterEach(async () => {
    rmSync(cwd, { recursive: true, force: true });
    await shutdownProviders(logger);
  }, 60000);

  test("reaps the provider CLI child when the run stalls", async (context) => {
    if (!claudeInstalled || process.platform === "win32") {
      context.skip();
    }

    const sinkhole = await startSinkhole();

    const manager = new AgentManager({
      clients: {
        claude: new ClaudeAgentClient({
          logger,
          runtimeSettings: {
            env: {
              ANTHROPIC_BASE_URL: `http://127.0.0.1:${sinkhole.port}`,
              ANTHROPIC_AUTH_TOKEN: "sinkhole",
              ANTHROPIC_API_KEY: "",
            },
          },
        }),
      },
      logger,
    });

    const before = providerCliPids();
    const spawned = new Set<string>();
    const watcher = setInterval(() => {
      for (const pid of providerCliPids()) {
        if (!before.has(pid)) {
          spawned.add(pid);
        }
      }
    }, 100);

    try {
      await expect(
        generateStructuredAgentResponse({
          manager,
          agentConfig: {
            provider: "claude",
            model: CLAUDE_TEST_MODEL,
            cwd,
            title: "Stalled Generation Test",
            internal: true,
          },
          persistSession: false,
          prompt: "Return JSON with a short message.",
          schema: z.object({ message: z.string() }),
          maxRetries: 0,
          timeoutMs: 20_000,
        }),
      ).rejects.toBeInstanceOf(StructuredAgentTimeoutError);
    } finally {
      clearInterval(watcher);
      await sinkhole.close();
    }

    await new Promise((resolve) => setTimeout(resolve, 2_000));
    const after = providerCliPids();

    expect(spawned.size).toBeGreaterThan(0);
    expect([...spawned].filter((pid) => after.has(pid))).toEqual([]);
  }, 120_000);
});

function countFilesUnder(directory: string): number {
  if (!existsSync(directory)) {
    return 0;
  }
  return readdirSync(directory, { recursive: true }).length;
}

describe("generateStructuredAgentResponse provider history (e2e)", () => {
  const logger = pino({ level: "silent" });
  let cwd: string;
  let codexInstalled = false;

  beforeAll(async () => {
    codexInstalled = await isCommandAvailable("codex");
  });

  beforeEach(() => {
    cwd = mkdtempSync(path.join(tmpdir(), "agent-response-loop-history-"));
  });

  afterEach(async () => {
    rmSync(cwd, { recursive: true, force: true });
    await shutdownProviders(logger);
  }, 60000);

  test("leaves no Codex session file for a run that does not persist", async (context) => {
    if (!codexInstalled) {
      context.skip();
    }
    const sessionsDirectory = path.join(
      process.env.CODEX_HOME ?? path.join(homedir(), ".codex"),
      "sessions",
    );
    const manager = new AgentManager({
      clients: { codex: new CodexAppServerAgentClient(logger) },
      logger,
    });

    const before = countFilesUnder(sessionsDirectory);
    const result = await generateStructuredAgentResponse({
      manager,
      agentConfig: {
        provider: "codex",
        model: "gpt-6-luna",
        thinkingOptionId: "low",
        modeId: "read-only",
        cwd,
        title: "Ephemeral Run Test",
        internal: true,
      },
      persistSession: false,
      prompt: 'Respond with exactly this JSON: {"message":"hello"}',
      schema: z.object({ message: z.string() }),
      maxRetries: 1,
    });

    expect(result.message.trim().toLowerCase()).toBe("hello");
    expect(countFilesUnder(sessionsDirectory)).toBe(before);
  }, 180000);
});

function listSessionFiles(directory: string): string[] {
  const entries = readdirSync(directory, { recursive: true }) as string[];
  return entries.filter((entry) => entry.endsWith(".jsonl"));
}

describe("generateSessionRecap (e2e)", () => {
  const logger = pino({ level: "silent" });
  let cwd: string;
  let claudeInstalled = false;

  beforeAll(async () => {
    claudeInstalled = await isCommandAvailable("claude");
  });

  beforeEach(() => {
    cwd = mkdtempSync(path.join(tmpdir(), "session-recap-"));
  });

  afterEach(async () => {
    rmSync(cwd, { recursive: true, force: true });
    await shutdownProviders(logger);
  }, 60000);

  test("falls through to the first working provider and leaves no Claude session file", async (context) => {
    if (!claudeInstalled) {
      context.skip();
    }
    const projectsDirectory = path.join(
      process.env.CLAUDE_CONFIG_DIR ?? path.join(homedir(), ".claude"),
      "projects",
    );
    const manager = new AgentManager({
      clients: { claude: new ClaudeAgentClient({ logger }) },
      logger,
    });

    const projectDirectoriesForCwd = () =>
      existsSync(projectsDirectory)
        ? readdirSync(projectsDirectory)
            .filter((name) => name.includes(path.basename(cwd)))
            .map((name) => path.join(projectsDirectory, name))
        : [];
    const result = await generateSessionRecap({
      manager,
      cwd,
      transcript: [
        "[User] Add a retry to the upload helper and cover it with a test.",
        "[Assistant] I added three retries with backoff and a test that fails twice, then passes.",
        "[User] Now update the docs for the new option.",
        "[Assistant] The docs page lists the option. The remaining work is the changelog entry.",
      ].join("\n"),
      // The first candidate is not a registered provider, so the run must fall through.
      providers: [
        { provider: "not-installed-provider", model: "none" },
        { provider: "claude", model: "haiku" },
      ],
      signal: new AbortController().signal,
    });

    expect(result?.provider).toBe("claude");
    expect(result?.model).toBe("haiku");
    expect(result?.text.length).toBeGreaterThan(0);
    // Claude names a project directory after the working directory, which is unique to this run.
    // It may create an empty memory directory, but no session file may exist.
    const sessionFiles = projectDirectoriesForCwd().flatMap(listSessionFiles);
    expect(sessionFiles).toEqual([]);
    for (const directory of projectDirectoriesForCwd()) {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 180000);
});
