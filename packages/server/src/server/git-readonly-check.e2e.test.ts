import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { createTestPaseoDaemon, DaemonClient } from "./test-utils/index.js";

test.skipIf(process.platform === "win32")(
  "DaemonClient.checkReadonlyGit answers for a registered workspace and refuses a path outside it",
  async () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "git-readonly-e2e-repo-")));
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "git-readonly-e2e-outside-")));
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, { cwd, stdio: "ignore" });
    const daemon = await createTestPaseoDaemon({ agentClients: {} });
    const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
    try {
      git(repo, "init", "-q");
      git(outside, "init", "-q");
      await client.connect();
      await client.openProject(repo);

      const clean = await client.checkReadonlyGit(repo);
      expect(clean).toMatchObject({ cwd: repo, safe: true, reason: null });

      const unregistered = await client.checkReadonlyGit(outside);
      expect(unregistered).toMatchObject({ cwd: outside, safe: false });
      expect(unregistered.reason).toEqual(expect.any(String));

      // A symlink inside the workspace that leads out of it is outside, although its path is not.
      symlinkSync(outside, join(repo, "escape"));
      const escaped = await client.checkReadonlyGit(join(repo, "escape"));
      expect(escaped).toMatchObject({ safe: false, reason: "cwd is outside every workspace" });

      // A change in the repository is seen by the next request, from a sub-directory too.
      mkdirSync(join(repo, "sub"));
      git(repo, "config", "core.pager", "less");
      const unsafe = await client.checkReadonlyGit(join(repo, "sub"));
      expect(unsafe).toMatchObject({ safe: false, reason: expect.stringContaining("core.pager") });
    } finally {
      await client.close();
      await daemon.close();
      rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      rmSync(outside, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
);
