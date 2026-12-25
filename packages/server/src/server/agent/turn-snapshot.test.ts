import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import pino from "pino";
import {
  captureTurnSnapshot,
  publishTurnEnd,
  publishTurnStart,
  removeTurnSnapshots,
  sweepTurnSnapshots,
  turnSnapshotRef,
} from "./turn-snapshot.js";

const dirs: string[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function tempRepo(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "turn-snapshot-")));
  dirs.push(dir);
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, ".gitignore"), "ignored.log\n");
  writeFileSync(join(dir, "tracked.txt"), "one\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "init");
  return dir;
}

function readRef(cwd: string, ref: string): string | null {
  try {
    return git(cwd, "rev-parse", "--verify", "-q", ref);
  } catch {
    return null;
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("captureTurnSnapshot", () => {
  test("stores tracked edits and untracked files but not ignored files", async () => {
    const repo = tempRepo();
    writeFileSync(join(repo, "tracked.txt"), "two\n");
    writeFileSync(join(repo, "new.txt"), "new\n");
    writeFileSync(join(repo, "ignored.log"), "noise\n");

    const sha = (await captureTurnSnapshot(repo)) as string;

    expect(git(repo, "show", `${sha}:tracked.txt`)).toBe("two");
    expect(git(repo, "show", `${sha}:new.txt`)).toBe("new");
    expect(git(repo, "ls-tree", "-r", "--name-only", sha)).not.toContain("ignored.log");
    expect(git(repo, "rev-list", "--parents", "-n1", sha)).toBe(sha);
  });

  test("leaves the real index, the stash and the working tree status unchanged", async () => {
    const repo = tempRepo();
    writeFileSync(join(repo, "new.txt"), "new\n");
    writeFileSync(join(repo, "tracked.txt"), "two\n");
    // status refreshes the index, so it runs before the index bytes are read.
    const statusBefore = git(repo, "status", "--porcelain");
    const indexBefore = readFileSync(join(repo, ".git", "index"));

    await captureTurnSnapshot(repo);

    expect(readFileSync(join(repo, ".git", "index")).equals(indexBefore)).toBe(true);
    expect(git(repo, "status", "--porcelain")).toBe(statusBefore);
    expect(git(repo, "stash", "list")).toBe("");
  });

  // Windows has no exec bit and allows neither the odd file name nor, without a privilege, a symlink.
  test.skipIf(process.platform === "win32")(
    "records the same tree as `git add -A`, from a subdirectory too",
    async () => {
      const repo = tempRepo();
      for (const name of ["gone.txt", "becomes-dir", "tool.sh", "to-link"]) {
        writeFileSync(join(repo, name), `${name}\n`);
      }
      mkdirSync(join(repo, "becomes-file"));
      writeFileSync(join(repo, "becomes-file", "inner"), "inner\n");
      git(repo, "add", ".");
      git(repo, "commit", "-qm", "more");
      rmSync(join(repo, "gone.txt"));
      rmSync(join(repo, "becomes-dir"));
      mkdirSync(join(repo, "becomes-dir"));
      writeFileSync(join(repo, "becomes-dir", "inner"), "inner\n");
      rmSync(join(repo, "becomes-file"), { recursive: true });
      writeFileSync(join(repo, "becomes-file"), "file\n");
      chmodSync(join(repo, "tool.sh"), 0o755);
      rmSync(join(repo, "to-link"));
      symlinkSync("tracked.txt", join(repo, "to-link"));
      writeFileSync(join(repo, "né w\nline.txt"), "odd name\n");
      mkdirSync(join(repo, "sub"));
      writeFileSync(join(repo, "staged.txt"), "staged\n");
      git(repo, "add", "staged.txt");
      writeFileSync(join(repo, "staged.txt"), "edited after staging\n");
      git(repo, "init", "-q", "nested");
      git(
        join(repo, "nested"),
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "nested",
      );

      const sha = (await captureTurnSnapshot(join(repo, "sub"))) as string;

      git(repo, "-c", "advice.addEmbeddedRepo=false", "add", "-A");
      expect(git(repo, "ls-tree", "-r", sha)).toBe(
        git(repo, "ls-tree", "-r", git(repo, "write-tree")),
      );
    },
  );

  test("records the commit of a submodule and does not scan the files in it", async () => {
    const source = tempRepo();
    const repo = tempRepo();
    git(repo, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", source, "sub");
    git(repo, "commit", "-qm", "sub");
    const pinned = git(join(repo, "sub"), "rev-parse", "HEAD");
    writeFileSync(join(repo, "sub", "tracked.txt"), "dirty\n");
    const trace = join(repo, "ignored.log");
    const previousTrace = process.env.GIT_TRACE;
    process.env.GIT_TRACE = trace;
    let sha: string;
    try {
      sha = (await captureTurnSnapshot(repo)) as string;
    } finally {
      if (previousTrace === undefined) delete process.env.GIT_TRACE;
      else process.env.GIT_TRACE = previousTrace;
    }

    expect(git(repo, "rev-parse", `${sha}:sub`)).toBe(pinned);
    const commands = readFileSync(trace, "utf8");
    expect(commands).toContain("diff-files");
    expect(commands).not.toContain("status --porcelain");

    git(
      join(repo, "sub"),
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-qam",
      "next",
    );
    const moved = (await captureTurnSnapshot(repo)) as string;
    expect(git(repo, "rev-parse", `${moved}:sub`)).toBe(
      git(join(repo, "sub"), "rev-parse", "HEAD"),
    );
  });

  test("reads an untracked file again only after it changed, and recovers from pruned objects", async () => {
    const repo = tempRepo();
    writeFileSync(join(repo, "same.txt"), "same\n");
    writeFileSync(join(repo, "edited.txt"), "before\n");
    await captureTurnSnapshot(repo);
    const same = git(repo, "hash-object", "same.txt");
    const object = `objects/${same.slice(0, 2)}/${same.slice(2)}`;
    rmSync(join(repo, git(repo, "rev-parse", "--git-path", object)));

    // The object of the unchanged file is not written again, so the tree cannot be made.
    writeFileSync(join(repo, "edited.txt"), "after it changed\n");
    await expect(captureTurnSnapshot(repo)).rejects.toThrow(same);

    const sha = (await captureTurnSnapshot(repo)) as string;
    expect(git(repo, "show", `${sha}:same.txt`)).toBe("same");
    expect(git(repo, "show", `${sha}:edited.txt`)).toBe("after it changed");
  });

  test("gives two snapshots of the same tree different shas", async () => {
    const repo = tempRepo();
    const first = await captureTurnSnapshot(repo, "agent-1");
    const second = await captureTurnSnapshot(repo, "agent-1");
    expect(first).not.toBe(second);
    expect(git(repo, "rev-parse", `${first}^{tree}`)).toBe(
      git(repo, "rev-parse", `${second}^{tree}`),
    );
  });

  test("returns null outside a git working tree", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "turn-snapshot-plain-")));
    dirs.push(dir);
    expect(await captureTurnSnapshot(dir)).toBeNull();
  });

  test("snapshots a repository without commits", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "turn-snapshot-empty-")));
    dirs.push(dir);
    git(dir, "init", "-q");
    writeFileSync(join(dir, "a.txt"), "a\n");
    const sha = await captureTurnSnapshot(dir);
    expect(git(dir, "show", `${sha}:a.txt`)).toBe("a");
  });
});

describe("turn snapshot refs", () => {
  test("a new turn start replaces the start ref and removes the end ref", async () => {
    const repo = tempRepo();
    const first = (await captureTurnSnapshot(repo)) as string;
    await publishTurnStart(repo, "agent-1", first);
    expect(readRef(repo, turnSnapshotRef("agent-1", "start"))).toBe(first);

    writeFileSync(join(repo, "later.txt"), "x\n");
    const end = (await captureTurnSnapshot(repo)) as string;
    expect(await publishTurnEnd(repo, "agent-1", first, end)).toBe(true);
    expect(readRef(repo, turnSnapshotRef("agent-1", "end"))).toBe(end);

    writeFileSync(join(repo, "later.txt"), "y\n");
    const second = (await captureTurnSnapshot(repo)) as string;
    await publishTurnStart(repo, "agent-1", second);
    expect(readRef(repo, turnSnapshotRef("agent-1", "start"))).toBe(second);
    expect(readRef(repo, turnSnapshotRef("agent-1", "end"))).toBeNull();
  });

  test("a late end snapshot does not overwrite a newer turn", async () => {
    const repo = tempRepo();
    const first = (await captureTurnSnapshot(repo)) as string;
    await publishTurnStart(repo, "agent-1", first);
    writeFileSync(join(repo, "later.txt"), "x\n");
    const second = (await captureTurnSnapshot(repo)) as string;
    await publishTurnStart(repo, "agent-1", second);

    expect(await publishTurnEnd(repo, "agent-1", first, second)).toBe(false);
    expect(readRef(repo, turnSnapshotRef("agent-1", "end"))).toBeNull();
    expect(readRef(repo, turnSnapshotRef("agent-1", "start"))).toBe(second);
  });

  test("removes both refs and leaves other agents alone", async () => {
    const repo = tempRepo();
    const sha = (await captureTurnSnapshot(repo)) as string;
    await publishTurnStart(repo, "agent-1", sha);
    await publishTurnEnd(repo, "agent-1", sha, sha);
    await publishTurnStart(repo, "agent-2", sha);

    await removeTurnSnapshots(repo, "agent-1");

    expect(readRef(repo, turnSnapshotRef("agent-1", "start"))).toBeNull();
    expect(readRef(repo, turnSnapshotRef("agent-1", "end"))).toBeNull();
    expect(readRef(repo, turnSnapshotRef("agent-2", "start"))).toBe(sha);
  });

  test("a sweep removes the refs of archived agents and leaves ids it does not know", async () => {
    const repo = tempRepo();
    mkdirSync(join(repo, "sub"));
    const sha = (await captureTurnSnapshot(repo)) as string;
    await publishTurnStart(repo, "archived", sha);
    await publishTurnStart(repo, "active", sha);
    await publishTurnStart(repo, "unknown", sha);

    await sweepTurnSnapshots({
      cwds: [repo, join(repo, "sub")],
      isArchived: (agentId) => agentId === "archived",
      logger: pino({ level: "silent" }),
    });

    expect(readRef(repo, turnSnapshotRef("archived", "start"))).toBeNull();
    expect(readRef(repo, turnSnapshotRef("active", "start"))).toBe(sha);
    expect(readRef(repo, turnSnapshotRef("unknown", "start"))).toBe(sha);
  });

  test("a sweep reads the archive state when it reaches each agent", async () => {
    const repo = tempRepo();
    const sha = (await captureTurnSnapshot(repo)) as string;
    await publishTurnStart(repo, "resumed", sha);
    const archived = new Set(["resumed"]);
    await sweepTurnSnapshots({
      cwds: [repo],
      isArchived: async (agentId) => {
        // The agent is resumed after the sweep started.
        archived.delete("resumed");
        return archived.has(agentId);
      },
      logger: pino({ level: "silent" }),
    });

    expect(readRef(repo, turnSnapshotRef("resumed", "start"))).toBe(sha);
  });
});
