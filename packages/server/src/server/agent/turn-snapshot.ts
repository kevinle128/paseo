import { randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { TTLCache } from "@isaacs/ttlcache";
import type { Logger } from "pino";
import { snapshotComparisonIndex } from "../../utils/checkout-git.js";
import { runGitCommand } from "../../utils/run-git-command.js";

/**
 * A turn snapshot is a parentless commit of the working tree, including untracked files that
 * `.gitignore` does not hide. Two refs per agent hold the snapshots of its latest turn, so a diff
 * can compare the tree at the start of the turn with its end.
 */
const TURN_REFS = "refs/paseo/turns";
const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: "Paseo",
  GIT_AUTHOR_EMAIL: "paseo@localhost",
  GIT_COMMITTER_NAME: "Paseo",
  GIT_COMMITTER_EMAIL: "paseo@localhost",
};

export function turnSnapshotRef(agentId: string, side: "start" | "end"): string {
  return `${TURN_REFS}/${agentId}/${side}`;
}

/**
 * Writes the working tree as a commit and returns its sha, or null outside a git working tree.
 * The real index and the stash stay untouched: files are added to a copy of the index.
 * The commit message holds a random nonce: two snapshots of the same tree in the same second
 * would otherwise share one sha, and the end-snapshot check could not tell their turns apart.
 */
export async function captureTurnSnapshot(cwd: string, agentId = "agent"): Promise<string | null> {
  const inside = await runGitCommand(["rev-parse", "--is-inside-work-tree"], {
    cwd,
    acceptExitCodes: [0, 128],
  });
  if (inside.exitCode !== 0 || inside.stdout.trim() !== "true") return null;
  const index = await snapshotComparisonIndex(cwd);
  try {
    const envOverlay = { GIT_INDEX_FILE: index.indexFile };
    await stageWorkingTree(cwd, envOverlay);
    const tree = (await runGitCommand(["write-tree"], { cwd, envOverlay })).stdout.trim();
    const commit = await runGitCommand(
      [
        "-c",
        "commit.gpgsign=false",
        "commit-tree",
        tree,
        "-m",
        `paseo turn snapshot ${agentId} ${randomUUID()}`,
      ],
      { cwd, envOverlay: GIT_IDENTITY },
    );
    return commit.stdout.trim();
  } catch (error) {
    // A known object can be gone after a prune; the next snapshot then writes them all again.
    hashedUntracked.clear();
    throw error;
  } finally {
    await index.cleanup();
  }
}

interface HashedFile {
  signature: string;
  objectId: string;
}

/**
 * The object ids of untracked files, by checkout root. The index holds nothing about these files, so
 * without this every snapshot reads all of them again, at each turn start and end.
 */
const hashedUntracked = new TTLCache<string, Map<string, HashedFile>>({
  ttl: 6 * 60 * 60_000,
  max: 50,
});
const LSTAT_BATCH = 64;

/**
 * Does what `git add -A` does, without its scan of every submodule. `git add` runs `git status`
 * inside each one to learn whether it is dirty, but a tree only records the commit a submodule is
 * at, and that scan can cover hundreds of thousands of files at each turn start and end.
 */
async function stageWorkingTree(cwd: string, envOverlay: NodeJS.ProcessEnv): Promise<void> {
  const root = (await runGitCommand(["rev-parse", "--show-toplevel"], { cwd })).stdout.replace(
    /\r?\n$/,
    "",
  );
  const changed = await runGitCommand(
    ["diff-files", "--name-only", "-z", "--ignore-submodules=dirty"],
    { cwd: root, envOverlay },
  );
  const untracked = await runGitCommand(["ls-files", "--others", "--exclude-standard", "-z"], {
    cwd: root,
    envOverlay,
  });
  const { entries, others } = await hashUntracked(root, splitPaths(untracked.stdout));
  const paths = [...splitPaths(changed.stdout), ...others];
  if (paths.length > 0) {
    await runGitCommand(["update-index", "--add", "--remove", "--replace", "-z", "--stdin"], {
      cwd: root,
      envOverlay,
      input: `${paths.join("\0")}\0`,
    });
  }
  // After the paths above: a file that became a folder has left the index by now.
  if (entries.length > 0) {
    await runGitCommand(["update-index", "--add", "--replace", "-z", "--index-info"], {
      cwd: root,
      envOverlay,
      input: `${entries.join("\0")}\0`,
    });
  }
}

function splitPaths(output: string): string[] {
  return output.split("\0").filter((path) => path.length > 0);
}

/**
 * Index entries for the untracked regular files; only a file that is new or changed since the last
 * snapshot is read. `others` are the paths git has to stage itself: symlinks and nested repositories.
 */
async function hashUntracked(
  root: string,
  paths: string[],
): Promise<{ entries: string[]; others: string[] }> {
  const known = hashedUntracked.get(root);
  const current = new Map<string, HashedFile>();
  const modes = new Map<string, string>();
  const others: string[] = [];
  const unread: { path: string; signature: string }[] = [];
  for (let start = 0; start < paths.length; start += LSTAT_BATCH) {
    const batch = paths.slice(start, start + LSTAT_BATCH);
    const stats = await Promise.all(
      batch.map((path) => lstat(join(root, path), { bigint: true }).catch(() => null)),
    );
    for (const [offset, path] of batch.entries()) {
      const stat = stats[offset];
      if (!stat) continue;
      if (!stat.isFile()) {
        // A nested repository is listed as `dir/`. Without the slash it is staged as its commit.
        others.push(path.replace(/\/$/, ""));
        continue;
      }
      modes.set(path, stat.mode & 0o100n ? "100755" : "100644");
      const signature = [stat.size, stat.mtimeNs, stat.ctimeNs, stat.ino].join(":");
      const hashed = known?.get(path);
      if (hashed?.signature === signature) current.set(path, hashed);
      else unread.push({ path, signature });
    }
  }
  if (unread.length > 0) {
    const objectIds = await runGitCommand(["hash-object", "-w", "--stdin-paths"], {
      cwd: root,
      input: `${unread.map(({ path }) => quotePath(path)).join("\n")}\n`,
    });
    const lines = objectIds.stdout.trim().split("\n");
    if (lines.length !== unread.length) throw new Error("git hash-object skipped a file");
    for (const [index, { path, signature }] of unread.entries()) {
      current.set(path, { signature, objectId: lines[index] });
    }
  }
  hashedUntracked.set(root, current);
  return {
    entries: [...current].map(([path, { objectId }]) => `${modes.get(path)} ${objectId}\t${path}`),
    others,
  };
}

/** `hash-object` reads one path per line, and a path in quotes with escapes. */
function quotePath(path: string): string {
  if (!/["\\\n]/.test(path)) return path;
  return `"${path.replace(/["\\]/g, "\\$&").replaceAll("\n", "\\n")}"`;
}

/** A new turn replaces the start snapshot and drops the end snapshot of the previous turn. */
export async function publishTurnStart(cwd: string, agentId: string, sha: string): Promise<void> {
  await runGitCommand(["update-ref", "--stdin"], {
    cwd,
    input:
      `start\n` +
      `update ${turnSnapshotRef(agentId, "start")} ${sha}\n` +
      `delete ${turnSnapshotRef(agentId, "end")}\n` +
      `commit\n`,
  });
}

/**
 * Writes the end snapshot only while the start ref still holds this turn's snapshot, so a turn
 * that finishes late cannot overwrite the refs of a newer turn. Returns whether it wrote.
 */
export async function publishTurnEnd(
  cwd: string,
  agentId: string,
  startSha: string,
  endSha: string,
): Promise<boolean> {
  const result = await runGitCommand(["update-ref", "--stdin"], {
    cwd,
    input:
      `start\n` +
      `verify ${turnSnapshotRef(agentId, "start")} ${startSha}\n` +
      `update ${turnSnapshotRef(agentId, "end")} ${endSha}\n` +
      `prepare\n` +
      `commit\n`,
    acceptExitCodes: [0, 128],
  });
  return result.exitCode === 0;
}

export async function removeTurnSnapshots(cwd: string, agentId: string): Promise<void> {
  await runGitCommand(["update-ref", "--stdin"], {
    cwd,
    input:
      `start\n` +
      `delete ${turnSnapshotRef(agentId, "start")}\n` +
      `delete ${turnSnapshotRef(agentId, "end")}\n` +
      `commit\n`,
    // Exit 128 is a directory that is not a repository: it holds no refs to remove.
    acceptExitCodes: [0, 128],
  });
}

/**
 * Removes the refs of agents this daemon archived, in every repository it knows. Refs of an id
 * the registry does not know may belong to another daemon on the same repository.
 */
export async function sweepTurnSnapshots(input: {
  cwds: Iterable<string>;
  /** Asked right before removal, so an agent resumed while the sweep runs keeps its refs. */
  isArchived: (agentId: string) => boolean | Promise<boolean>;
  logger: Logger;
}): Promise<void> {
  for (const cwd of new Set(input.cwds)) {
    try {
      const listed = await runGitCommand(["for-each-ref", "--format=%(refname)", `${TURN_REFS}/`], {
        cwd,
        acceptExitCodes: [0, 128],
      });
      if (listed.exitCode !== 0) continue;
      const agentIds = new Set<string>();
      for (const name of listed.stdout.split("\n")) {
        const agentId = name.slice(TURN_REFS.length + 1).split("/")[0];
        if (agentId) agentIds.add(agentId);
      }
      for (const agentId of agentIds) {
        if (await input.isArchived(agentId)) await removeTurnSnapshots(cwd, agentId);
      }
    } catch (err) {
      input.logger.warn({ err, cwd }, "Could not sweep turn snapshots");
    }
  }
}
