import { execSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";

import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "../test-utils/paseo-daemon.js";

const cleanupPaths = new Set<string>();
const cleanupDaemons = new Set<TestPaseoDaemon>();
const cleanupClients = new Set<DaemonClient>();

afterEach(async () => {
  await Promise.all(Array.from(cleanupClients, (client) => client.close().catch(() => undefined)));
  cleanupClients.clear();
  await Promise.all(Array.from(cleanupDaemons, (daemon) => daemon.close().catch(() => undefined)));
  cleanupDaemons.clear();
  await Promise.all(
    Array.from(cleanupPaths, (target) => rm(target, { recursive: true, force: true })),
  );
  cleanupPaths.clear();
});

// The daemon is in-process with its own temporary home and an OS-picked loopback port.
// Cloud hosts resolve without any network access.
test("a workspace descriptor lists the submodules of the checkout with their own forge", async () => {
  const previousSupervised = process.env.PASEO_SUPERVISED;
  process.env.PASEO_SUPERVISED = "0";
  try {
    const repoRoot = realpathSync(mkdtempSync(path.join(os.tmpdir(), "paseo-submodules-repo-")));
    const paseoHomeRoot = realpathSync(
      mkdtempSync(path.join(os.tmpdir(), "paseo-submodules-home-")),
    );
    cleanupPaths.add(repoRoot);
    cleanupPaths.add(paseoHomeRoot);

    const run = (command: string) => execSync(command, { cwd: repoRoot, stdio: "pipe" });
    run("git init -b main");
    run("git config user.email 'test@getpaseo.dev'");
    run("git config user.name 'Paseo Test'");
    run("git remote add origin https://git.invalid/group/parent.git");
    writeFileSync(
      path.join(repoRoot, ".gitmodules"),
      '[submodule "plane"]\n\tpath = plane\n\turl = https://token@github.com/kevinle128/plane.git\n',
      "utf8",
    );
    writeFileSync(path.join(repoRoot, "README.md"), "# repo\n", "utf8");
    run("git add README.md .gitmodules");
    run("git -c commit.gpgSign=false commit -m 'initial'");

    const daemon = await createTestPaseoDaemon({ paseoHomeRoot, cleanup: false });
    cleanupDaemons.add(daemon);
    const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
    cleanupClients.add(client);
    await client.connect();
    await client.fetchAgents({ subscribe: {} });

    const created = await client.createWorkspace({ source: { kind: "directory", path: repoRoot } });
    expect(created.error).toBeNull();

    await expect
      .poll(async () => {
        const { entries } = await client.fetchWorkspaces();
        return entries.find((entry) => entry.id === created.workspace!.id)?.submodules;
      })
      .toEqual([
        {
          name: "plane",
          path: "plane",
          remoteUrl: "https://github.com/kevinle128/plane.git",
          forge: "github",
          forgeWeb: { host: "github.com" },
        },
      ]);
  } finally {
    if (previousSupervised === undefined) delete process.env.PASEO_SUPERVISED;
    else process.env.PASEO_SUPERVISED = previousSupervised;
  }
}, 30_000);
