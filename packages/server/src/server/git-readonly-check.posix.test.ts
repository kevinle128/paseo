// POSIX-only: git fixtures with symlink-free paths, hook files with mode bits
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { isPlatform } from "../test-utils/platform.js";
import {
  checkReadonlyGit,
  exactRealpath,
  resolveDirectoryWithinWorkspaces,
} from "./git-readonly-check.js";

vi.mock("node:fs/promises", async (importActual) => {
  const actual = await importActual<typeof import("node:fs/promises")>();
  return {
    ...actual,
    realpath: async (path: string, options?: unknown) => {
      const real = await (actual.realpath as (p: string, o?: unknown) => Promise<unknown>)(
        path,
        options,
      );
      if (path.endsWith("/odd-link") && Buffer.isBuffer(real))
        return Buffer.concat([real, Buffer.from([0xff])]);
      return real;
    },
  };
});

const GITDIR = ".git";

function sh(cwd: string, ...args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

describe.skipIf(isPlatform("win32"))("checkReadonlyGit", () => {
  let repo = "";
  let home = "";
  const saved = {
    HOME: process.env.HOME,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  };

  beforeAll(() => {
    // The user's global config may set program-running keys; the tests are about the repository's own settings.
    home = realpathSync(mkdtempSync(join(tmpdir(), "paseo-gitro-home-")));
    process.env.HOME = home;
    process.env.XDG_CONFIG_HOME = join(home, ".config");
    repo = realpathSync(mkdtempSync(join(tmpdir(), "paseo-gitro-")));
    sh(repo, "init", "-q");
  });

  afterAll(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(repo, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  async function fresh(dir: string) {
    return checkReadonlyGit(dir);
  }

  function makeSubmodulePair(prefix: string): { base: string; parent: string } {
    const base = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    const child = join(base, "child");
    const parent = join(base, "parent");
    mkdirSync(child);
    sh(child, "init", "-q");
    sh(
      child,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "x",
    );
    mkdirSync(parent);
    sh(parent, "init", "-q");
    sh(parent, "-c", "protocol.file.allow=always", "submodule", "add", "-q", child, "sub");
    return { base, parent };
  }

  test("a clean repository is safe with no reason", async () => {
    expect(await fresh(repo)).toEqual({ safe: true, reason: null });
  });

  test.each([
    ["core.pager", "less"],
    ["filter.lfs.smudge", "x"],
    ["diff.external", "x"],
    ["diff.pdf.textconv", "x"],
    ["core.fsmonitor", "x"],
    ["core.useBuiltinFSMonitor", "true"],
    ["lfs.extension.x.clean", "x"],
    ["lfs.customtransfer.x.path", "x"],
    ["log.showSignature", "true"],
    ["format.pretty", "%G?"],
    ["format.pretty", "format:%h%+GG"],
    ["format.pretty", "format:%-G?"],
    ["pretty.sig", "format:%GS %s"],
    ["pretty.sig", "format:% G?"],
    ["extensions.partialclone", "origin"],
    ["remote.origin.promisor", "true"],
    ["remote.origin.partialclonefilter", "blob:none"],
  ])("%s makes the repository unsafe", async (key, value) => {
    sh(repo, "config", key, value);
    try {
      const verdict = await fresh(repo);
      expect(verdict.safe).toBe(false);
      expect(verdict.reason).toContain(key.toLowerCase());
    } finally {
      sh(repo, "config", "--unset", key);
    }
  });

  test.each([
    ["lfs.Extension.x.clean", "x"],
    ["lfs.CustomTransfer.x.path", "x"],
  ])("mixed-case %s makes the repository unsafe", async (key, value) => {
    sh(repo, "config", key, value);
    try {
      const verdict = await fresh(repo);
      expect(verdict.safe).toBe(false);
      expect(verdict.reason).toContain(key);
    } finally {
      sh(repo, "config", "--unset", key);
    }
  });

  test("format.pretty and pretty.<name> without %G are safe", async () => {
    sh(repo, "config", "format.pretty", "oneline");
    sh(repo, "config", "pretty.short", "format:%h %s");
    try {
      expect(await fresh(repo)).toEqual({ safe: true, reason: null });
    } finally {
      sh(repo, "config", "--unset", "format.pretty");
      sh(repo, "config", "--unset", "pretty.short");
    }
  });

  test("the exact standard git-lfs filter is safe, anything else is not", async () => {
    const set = (key: string, value: string) => sh(repo, "config", "--add", key, value);
    const reset = () => {
      for (const key of [
        "filter.lfs.clean",
        "filter.lfs.smudge",
        "filter.lfs.process",
        "filter.other.clean",
      ]) {
        try {
          sh(repo, "config", "--unset-all", key);
        } catch {
          // not set
        }
      }
    };
    try {
      set("filter.lfs.clean", "git-lfs clean -- %f");
      set("filter.lfs.smudge", "git-lfs smudge -- %f");
      set("filter.lfs.process", "git-lfs filter-process");
      expect(await fresh(repo)).toEqual({ safe: true, reason: null });

      reset();
      set("filter.lfs.clean", "git-lfs clean -- %f; touch x");
      expect((await fresh(repo)).safe).toBe(false);

      reset();
      set("filter.lfs.smudge", "git-lfs smudge -- %f");
      set("filter.lfs.smudge", "evil");
      expect((await fresh(repo)).safe).toBe(false);

      reset();
      set("filter.other.clean", "git-lfs clean -- %f");
      expect((await fresh(repo)).safe).toBe(false);

      reset();
      sh(repo, "config", "filter.lfs.clean", "git-lfs clean -- %f\nevil");
      expect((await fresh(repo)).safe).toBe(false);

      reset();
      sh(repo, "config", "filter.lfs.clean", " git-lfs clean -- %f ");
      expect((await fresh(repo)).safe).toBe(false);
    } finally {
      reset();
    }
  });

  test("a post-index-change hook makes the repository unsafe", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "paseo-gitro-hook-")));
    try {
      sh(dir, "init", "-q");
      expect((await fresh(dir)).safe).toBe(true);
      mkdirSync(join(dir, ".git", "hooks"), { recursive: true });
      writeFileSync(join(dir, ".git", "hooks", "post-index-change"), "#!/bin/sh\n");
      const verdict = await fresh(dir);
      expect(verdict.safe).toBe(false);
      expect(verdict.reason).toContain("post-index-change");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a checked-out submodule's own config is checked", async () => {
    const { base, parent } = makeSubmodulePair("paseo-gitro-sub-");
    try {
      expect((await fresh(parent)).safe).toBe(true);
      sh(join(parent, "sub"), "config", "diff.x.textconv", "touch x");
      expect((await fresh(parent)).safe).toBe(false);
      sh(join(parent, "sub"), "config", "--unset", "diff.x.textconv");
      expect((await fresh(parent)).safe).toBe(true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("a submodule is found by its gitlink when the modules file is gone", async () => {
    const { base, parent } = makeSubmodulePair("paseo-gitro-gitlink-");
    try {
      rmSync(join(parent, ".gitmodules"));
      sh(parent, "rm", "-q", "--cached", ".gitmodules");
      sh(join(parent, "sub"), "config", "core.fsmonitor", "touch x");
      expect((await fresh(parent)).safe).toBe(false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("more than twenty submodules are unsafe", async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "paseo-gitro-many-")));
    try {
      sh(base, "init", "-q");
      const oid = "1".repeat(40);
      for (let i = 0; i < 21; i++) {
        mkdirSync(join(base, `s${i}`));
        sh(join(base, `s${i}`), "init", "-q");
        sh(base, "update-index", "--add", "--cacheinfo", `160000,${oid},s${i}`);
      }
      const verdict = await fresh(base);
      expect(verdict.safe).toBe(false);
      expect(verdict.reason).toContain("submodules");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("a promisor remote in a checked-out submodule is unsafe", async () => {
    const { base, parent } = makeSubmodulePair("paseo-gitro-promisor-");
    try {
      sh(join(parent, "sub"), "config", "remote.origin.promisor", "true");
      const verdict = await fresh(parent);
      expect(verdict.safe).toBe(false);
      expect(verdict.reason).toContain("remote.origin.promisor");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("a module repository that is not in the index is checked, and counts toward the limit", async () => {
    const { base, parent } = makeSubmodulePair("paseo-gitro-modules-");
    try {
      const modules = join(parent, GITDIR, "modules");
      sh(parent, "rm", "-q", "--cached", "sub");
      expect((await fresh(parent)).safe).toBe(true);
      const module = join(modules, "sub");
      sh(module, "config", "core.pager", "x");
      const verdict = await fresh(parent);
      expect(verdict.safe).toBe(false);
      expect(verdict.reason).toContain("core.pager");
      sh(module, "config", "--unset", "core.pager");

      // A nested module sits under its parent's own modules directory, and a name can hold a slash.
      const nested = join(module, "modules", "deep", "er");
      mkdirSync(nested, { recursive: true });
      sh(nested, "init", "--bare", "-q");
      expect((await fresh(parent)).safe).toBe(true);
      sh(nested, "config", "diff.external", "x");
      expect((await fresh(parent)).safe).toBe(false);
      sh(nested, "config", "--unset", "diff.external");

      for (let i = 0; i < 19; i++) {
        const dir = join(modules, `m${i}`);
        mkdirSync(dir);
        sh(dir, "init", "--bare", "-q");
      }
      // sub, deep/er and 19 more are 21 repositories.
      const many = await fresh(parent);
      expect(many.safe).toBe(false);
      expect(many.reason).toContain("submodules");
      rmSync(join(modules, "m0"), { recursive: true, force: true });
      expect((await fresh(parent)).safe).toBe(true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("a module directory that leads outside the git directory is unsafe", async () => {
    const { base, parent } = makeSubmodulePair("paseo-gitro-modlink-");
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "paseo-gitro-modout-")));
    try {
      sh(outside, "init", "--bare", "-q");
      symlinkSync(outside, join(parent, GITDIR, "modules", "escape"));
      const verdict = await fresh(parent);
      expect(verdict.safe).toBe(false);
      expect(verdict.reason).toContain("outside the git directory");
    } finally {
      rmSync(base, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("a relative core.hooksPath is read from the work tree, for the repository, a submodule and a module", async () => {
    const { base, parent } = makeSubmodulePair("paseo-gitro-hooks-");
    try {
      const hookIn = (dir: string) => {
        mkdirSync(join(dir, "hp"), { recursive: true });
        writeFileSync(join(dir, "hp", "post-index-change"), "#!/bin/sh\n");
      };
      const expectHook = async (dir: string) => {
        const verdict = await fresh(dir);
        expect(verdict.safe).toBe(false);
        expect(verdict.reason).toContain("post-index-change");
      };

      // The repository itself, asked from a sub-directory.
      sh(parent, "config", "core.hooksPath", "hp");
      mkdirSync(join(parent, "deep"));
      expect((await fresh(join(parent, "deep"))).safe).toBe(true);
      hookIn(parent);
      await expectHook(join(parent, "deep"));
      sh(parent, "config", "--unset", "core.hooksPath");

      // A checked-out submodule.
      const sub = join(parent, "sub");
      sh(sub, "config", "core.hooksPath", "hp");
      expect((await fresh(parent)).safe).toBe(true);
      hookIn(sub);
      await expectHook(parent);
      rmSync(join(sub, "hp"), { recursive: true, force: true });

      // A module that is no longer in the index: its work tree comes from core.worktree, never from the git directory.
      sh(parent, "rm", "-q", "--cached", "sub");
      expect((await fresh(parent)).safe).toBe(true);
      hookIn(sub);
      await expectHook(parent);
      rmSync(join(sub, "hp"), { recursive: true, force: true });
      mkdirSync(join(parent, GITDIR, "modules", "sub", "hp"));
      writeFileSync(
        join(parent, GITDIR, "modules", "sub", "hp", "post-index-change"),
        "#!/bin/sh\n",
      );
      expect((await fresh(parent)).safe).toBe(true);
      rmSync(join(parent, GITDIR, "modules", "sub", "hp"), { recursive: true, force: true });

      // The work tree cannot be found: core.worktree missing, or pointing at a directory that is gone (git itself then fails).
      sh(sub, "config", "--unset", "core.worktree");
      const unknown = await fresh(parent);
      expect(unknown.safe).toBe(false);
      expect(unknown.reason).toContain("work tree");
      sh(join(parent, GITDIR, "modules", "sub"), "config", "core.worktree", "../../../gone");
      const gone = await fresh(parent);
      expect(gone.safe).toBe(false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("a link back into the modules folder ends the walk as unsafe", async () => {
    const { base, parent } = makeSubmodulePair("paseo-gitro-loop-");
    try {
      const modules = join(parent, GITDIR, "modules");
      symlinkSync(modules, join(modules, "loop"));
      const verdict = await fresh(parent);
      expect(verdict.safe).toBe(false);
      expect(verdict.reason).toContain("reached twice");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("more directories under the modules folder than the bound are unsafe", async () => {
    const { base, parent } = makeSubmodulePair("paseo-gitro-dirs-");
    try {
      const modules = join(parent, GITDIR, "modules");
      for (let i = 0; i < 1001; i++) mkdirSync(join(modules, `d${i}`));
      const verdict = await fresh(parent);
      expect(verdict.safe).toBe(false);
      expect(verdict.reason).toContain("directories");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("a module work tree reached through a symlink and .. is resolved by git, not by text", async () => {
    const { base, parent } = makeSubmodulePair("paseo-gitro-wtlink-");
    try {
      const real = join(base, "real");
      mkdirSync(join(real, "inner"), { recursive: true });
      mkdirSync(join(real, "hp"));
      writeFileSync(join(real, "hp", "post-index-change"), "#!/bin/sh\n");
      symlinkSync(join(real, "inner"), join(base, "link"));
      sh(parent, "rm", "-q", "--cached", "sub");
      const module = join(parent, GITDIR, "modules", "sub");
      // Read as text, link/.. is the base directory; the file system takes it to real/, which holds the hook.
      sh(module, "config", "core.worktree", `${base}/link/..`);
      sh(module, "config", "core.hooksPath", "hp");
      const verdict = await fresh(parent);
      expect(verdict.safe).toBe(false);
      expect(verdict.reason).toContain("post-index-change");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("more entries in one modules directory than the bound are unsafe", async () => {
    const { base, parent } = makeSubmodulePair("paseo-gitro-entries-");
    try {
      const flat = join(parent, GITDIR, "modules", "flat");
      mkdirSync(flat);
      for (let i = 0; i < 10_001; i++) writeFileSync(join(flat, `f${i}`), "");
      const verdict = await fresh(parent);
      expect(verdict.safe).toBe(false);
      expect(verdict.reason).toContain("entries");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("a modules walk past its deadline is unsafe, checked for each entry", async () => {
    const { base, parent } = makeSubmodulePair("paseo-gitro-clock-");
    try {
      const flat = join(parent, GITDIR, "modules", "flat");
      mkdirSync(flat);
      for (let i = 0; i < 50; i++) writeFileSync(join(flat, `f${i}`), "");
      expect((await checkReadonlyGit(parent)).safe).toBe(true);
      // Each clock read is one second later, so the 5 s deadline passes inside the 50 entries of one directory.
      let ticks = 0;
      const verdict = await checkReadonlyGit(parent, () => 1000 * ticks++);
      expect(verdict.safe).toBe(false);
      expect(verdict.reason).toContain("ms to read");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test.each(["C:hooks", "\u20ac:hooks", "hooks\\x", "my hooks"])(
    "core.hooksPath %j is refused",
    async (value) => {
      sh(repo, "config", "core.hooksPath", value);
      try {
        const verdict = await fresh(repo);
        expect(verdict.safe).toBe(false);
        expect(verdict.reason).toContain("characters this check does not accept");
      } finally {
        sh(repo, "config", "--unset", "core.hooksPath");
      }
    },
  );

  test.each([".githooks", "tools/hooks"])(
    "core.hooksPath %s is checked for the index hook",
    async (value) => {
      sh(repo, "config", "core.hooksPath", value);
      try {
        expect(await fresh(repo)).toEqual({ safe: true, reason: null });
        mkdirSync(join(repo, value), { recursive: true });
        writeFileSync(join(repo, value, "post-index-change"), "#!/bin/sh\n");
        const verdict = await fresh(repo);
        expect(verdict.safe).toBe(false);
        expect(verdict.reason).toContain("post-index-change");
      } finally {
        sh(repo, "config", "--unset", "core.hooksPath");
        rmSync(join(repo, value.split("/")[0]), { recursive: true, force: true });
      }
    },
  );

  test("a git in a relative or empty PATH entry of the checked directory is never run", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "paseo-gitro-path-")));
    const before = process.env.PATH;
    try {
      sh(dir, "init", "-q");
      const marker = join(dir, "marker");
      mkdirSync(join(dir, "bin"));
      writeFileSync(join(dir, "bin", "git"), `#!/bin/sh\ntouch '${marker}'\nexit 1\n`);
      chmodSync(join(dir, "bin", "git"), 0o755);
      process.env.PATH = `:bin:./bin:${before}`;
      expect(await fresh(dir)).toEqual({ safe: true, reason: null });
      expect(existsSync(marker)).toBe(false);
    } finally {
      process.env.PATH = before;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a PATH without an absolute git entry is unsafe", async () => {
    const before = process.env.PATH;
    try {
      process.env.PATH = ":bin";
      const verdict = await fresh(repo);
      expect(verdict.safe).toBe(false);
      expect(verdict.reason).toContain("git is not available");
    } finally {
      process.env.PATH = before;
    }
  });

  test("a path that resolves to bytes that are not valid UTF-8 is unsafe", async () => {
    // APFS refuses such names, so the file system answer is faked for one path.
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "paseo-gitro-odd-")));
    try {
      sh(dir, "init", "-q");
      mkdirSync(join(dir, "odd-link"));
      sh(join(dir, "odd-link"), "init", "-q");
      sh(dir, "update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},odd-link`);
      const verdict = await fresh(dir);
      expect(verdict.safe).toBe(false);
      expect(verdict.reason).toContain("UTF-8");
      await expect(exactRealpath(join(dir, "odd-link"))).rejects.toThrow("UTF-8");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a directory that is not a repository, or does not exist, is unsafe with a reason", async () => {
    const plain = realpathSync(mkdtempSync(join(tmpdir(), "paseo-gitro-plain-")));
    try {
      for (const dir of [plain, join(plain, "missing")]) {
        const verdict = await fresh(dir);
        expect(verdict.safe).toBe(false);
        expect(verdict.reason).toEqual(expect.any(String));
      }
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  test("git missing from PATH is unsafe with a reason", async () => {
    const before = process.env.PATH;
    try {
      process.env.PATH = "/nonexistent-paseo-path";
      const verdict = await fresh(repo);
      expect(verdict.safe).toBe(false);
      expect(verdict.reason).toContain("git");
    } finally {
      process.env.PATH = before;
    }
  });

  test("a config change is seen on the next call", async () => {
    expect((await fresh(repo)).safe).toBe(true);
    sh(repo, "config", "core.pager", "x");
    try {
      expect((await fresh(repo)).safe).toBe(false);
    } finally {
      sh(repo, "config", "--unset", "core.pager");
    }
    expect((await fresh(repo)).safe).toBe(true);
  });

  test("the check never runs the configured file monitor", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "paseo-gitro-fsm-")));
    try {
      sh(dir, "init", "-q");
      const marker = join(dir, "marker");
      const script = join(home, "fsmonitor.sh");
      writeFileSync(script, `#!/bin/sh\ntouch '${marker}'\n`);
      chmodSync(script, 0o755);
      sh(dir, "config", "core.fsmonitor", script);
      const verdict = await fresh(dir);
      expect(verdict.safe).toBe(false);
      expect(verdict.reason).toContain("core.fsmonitor");
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("GIT_* variables of the daemon do not change what is inspected", async () => {
    const other = realpathSync(mkdtempSync(join(tmpdir(), "paseo-gitro-env-")));
    // The variables are set only around the check, so the fixture's own git calls do not read them.
    const withGitEnv = async (dir: string) => {
      const vars = {
        GIT_DIR: join(other, ".git"),
        GIT_WORK_TREE: other,
        GIT_CONFIG: "/dev/null",
        GIT_CONFIG_COUNT: "0",
      };
      Object.assign(process.env, vars);
      try {
        return await fresh(dir);
      } finally {
        for (const name of Object.keys(vars)) delete process.env[name];
      }
    };
    try {
      sh(other, "init", "-q");
      sh(other, "config", "core.pager", "x");
      // The clean repository is not reported unsafe for the other one's config.
      expect(await withGitEnv(repo)).toEqual({ safe: true, reason: null });
      sh(repo, "config", "core.pager", "x");
      sh(other, "config", "--unset", "core.pager");
      // The unsafe repository is still reported although the variables point at a clean one.
      expect((await withGitEnv(repo)).safe).toBe(false);
    } finally {
      try {
        sh(repo, "config", "--unset", "core.pager");
      } catch {
        // already unset
      }
      rmSync(other, { recursive: true, force: true });
    }
  });

  test("the global config and its includeIf files are respected", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "paseo-gitro-glob-")));
    const gitconfig = join(home, ".gitconfig");
    try {
      sh(dir, "init", "-q");
      writeFileSync(gitconfig, "[core]\n\tpager = less\n");
      const global = await fresh(dir);
      expect(global.safe).toBe(false);
      expect(global.reason).toContain("core.pager");

      const included = join(home, "included.conf");
      writeFileSync(included, "[diff]\n\texternal = x\n");
      writeFileSync(gitconfig, `[includeIf "gitdir:${dir}/"]\n\tpath = ${included}\n`);
      const viaInclude = await fresh(dir);
      expect(viaInclude.safe).toBe(false);
      expect(viaInclude.reason).toContain("diff.external");
      expect((await fresh(repo)).safe).toBe(true);
    } finally {
      rmSync(gitconfig, { force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a submodule path that is a symlink to outside the repository is unsafe", async () => {
    const { base, parent } = makeSubmodulePair("paseo-gitro-link-");
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "paseo-gitro-out-")));
    try {
      sh(outside, "init", "-q");
      rmSync(join(parent, "sub"), { recursive: true, force: true });
      symlinkSync(outside, join(parent, "sub"));
      const verdict = await fresh(parent);
      expect(verdict.safe).toBe(false);
      expect(verdict.reason).toContain("outside the repository");
    } finally {
      rmSync(base, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("a submodule path that is not valid UTF-8 is unsafe, not skipped", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "paseo-gitro-bytes-")));
    try {
      sh(dir, "init", "-q");
      const entry = Buffer.concat([
        Buffer.from(`160000 ${"1".repeat(40)}\t`),
        Buffer.from([0x73, 0xff, 0x62, 0]),
      ]);
      execFileSync("git", ["update-index", "-z", "--add", "--index-info"], {
        cwd: dir,
        input: entry,
        stdio: ["pipe", "ignore", "ignore"],
      });
      const verdict = await fresh(dir);
      expect(verdict.safe).toBe(false);
      expect(verdict.reason).toContain("UTF-8");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a linked worktree checks module repositories under the common git directory", async () => {
    const { base, parent } = makeSubmodulePair("paseo-gitro-wt-");
    try {
      sh(
        parent,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "-q",
        "-m",
        "add submodule",
      );
      const wt = join(base, "wt");
      sh(parent, "worktree", "add", "-q", "-b", "wt-branch", wt);
      // Remove the submodule from the worktree's index so it is only reachable via <commondir>/modules.
      sh(wt, "rm", "-q", "--cached", "sub");
      expect(await fresh(wt)).toEqual({ safe: true, reason: null });

      const sharedModule = join(parent, GITDIR, "modules", "sub");
      sh(sharedModule, "config", "core.pager", "x");
      const badConfig = await fresh(wt);
      expect(badConfig.safe).toBe(false);
      expect(badConfig.reason).toContain("core.pager");
      sh(sharedModule, "config", "--unset", "core.pager");
      expect(await fresh(wt)).toEqual({ safe: true, reason: null });

      mkdirSync(join(sharedModule, "hooks"), { recursive: true });
      writeFileSync(join(sharedModule, "hooks", "post-index-change"), "#!/bin/sh\n");
      const badHook = await fresh(wt);
      expect(badHook.safe).toBe(false);
      expect(badHook.reason).toContain("post-index-change");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("unmerged submodule index stages count once toward the submodule limit", async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "paseo-gitro-stages-")));
    try {
      sh(base, "init", "-q");
      const lines: string[] = [];
      for (let i = 0; i < 7; i++) {
        mkdirSync(join(base, `s${i}`));
        sh(join(base, `s${i}`), "init", "-q");
        for (const stage of [1, 2, 3]) {
          lines.push(`160000 ${String(stage).repeat(40)} ${stage}\ts${i}\0`);
        }
      }
      execFileSync("git", ["update-index", "-z", "--index-info"], {
        cwd: base,
        input: Buffer.from(lines.join("")),
        stdio: ["pipe", "ignore", "ignore"],
      });
      expect(await fresh(base)).toEqual({ safe: true, reason: null });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("resolveDirectoryWithinWorkspaces rejects external paths and escaping symlinks without touching targets", async () => {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), "paseo-gitro-ws-")));
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "paseo-gitro-ext-")));
    try {
      mkdirSync(join(workspace, "inner"));
      symlinkSync(join(workspace, "inner"), join(workspace, "in-link"));
      symlinkSync(outside, join(workspace, "out-existing"));
      symlinkSync(join(outside, "missing"), join(workspace, "out-missing"));
      symlinkSync("../../nonexistent", join(workspace, "out-relative"));

      expect(await resolveDirectoryWithinWorkspaces(outside, [workspace])).toBeNull();
      expect(
        await resolveDirectoryWithinWorkspaces(join(outside, "missing"), [workspace]),
      ).toBeNull();
      expect(
        await resolveDirectoryWithinWorkspaces(join(workspace, "out-existing"), [workspace]),
      ).toBeNull();
      expect(
        await resolveDirectoryWithinWorkspaces(join(workspace, "out-missing"), [workspace]),
      ).toBeNull();
      expect(
        await resolveDirectoryWithinWorkspaces(join(workspace, "out-relative"), [workspace]),
      ).toBeNull();
      expect(
        await resolveDirectoryWithinWorkspaces(join(workspace, "in-link"), [workspace]),
      ).toBe(join(workspace, "inner"));
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
