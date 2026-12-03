import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, opendir, readlink, realpath, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, sep } from "node:path";
import { promisify } from "node:util";
import { isPathInsideRoot } from "../utils/path.js";

/** The verdict covers the repository configuration at the time of the check only. A directory changed afterwards, and the
 * environment or pager of the git command that runs later, are outside it.
 *
 * The settings that make git run another program or reach a network during a read: a pager, a diff or text filter, a file
 * monitor, a signing or signature-verifying program, a signature display (`log.showSignature`, or `format.pretty` /
 * `pretty.<name>` with a `%G` signature placeholder, makes `git log`/`git show` verify signatures), an editor, git-lfs
 * extensions or custom transfer agents, or a partial clone (`extensions.partialclone`, `remote.<name>.promisor` and
 * `remote.<name>.partialclonefilter`, see git-config(1) and gitrepository-layout(5): reading an object that is missing then
 * fetches it from the promisor remote through a remote helper). Keys are matched as git stores them (section and variable in
 * lower case). */
const RUNNING_SETTINGS =
  "^(core\\.fsmonitor|core\\.usebuiltinfsmonitor|core\\.pager|diff\\.external|diff\\..+\\.(textconv|command)|filter\\..+\\.(clean|smudge|process)|lfs\\.[Ee][Xx][Tt][Ee][Nn][Ss][Ii][Oo][Nn]\\..+|lfs\\.[Cc][Uu][Ss][Tt][Oo][Mm][Tt][Rr][Aa][Nn][Ss][Ff][Ee][Rr]\\..+|gpg\\.program|gpg\\..+\\.program|log\\.showsignature|format\\.pretty|pretty\\..+|pager\\..+|interactive\\.difffilter|sequence\\.editor|core\\.editor|extensions\\.partialclone|remote\\..+\\.(promisor|partialclonefilter))$";
/** The standard git-lfs filter settings, which only run `git-lfs`; any other value of these keys is refused. */
const STANDARD_LFS = new Map([
  ["filter.lfs.clean", "git-lfs clean -- %f"],
  ["filter.lfs.smudge", "git-lfs smudge -- %f"],
  ["filter.lfs.process", "git-lfs filter-process"],
]);
const MAX_SYMLINK_HOPS = 40;
const TIMEOUT_MS = 1_500;
const MAX_SUBMODULES = 20;
/** The walk of a `modules` folder reads at most this many directories (a real folder holds one per submodule, so tens) and
 * for at most this long from the start of the check; more of either is unsafe. */
const MAX_MODULE_DIRS = 1_000;
/** The walk also examines at most this many directory entries in all (files too), so one flat directory cannot run on. */
const MAX_MODULE_ENTRIES = 10_000;
const MODULES_WALK_MS = 5_000;
/** The index listing of a large repository is long; a listing past this is an error, so the answer is unsafe. */
const MAX_OUTPUT = 64 * 1024 * 1024;
/** `git status` and `git diff` run this hook after they refresh the index. */
const INDEX_HOOK = "hooks/post-index-change";
/** Put before every git command except the config scan, so that a configured file monitor is not started by the check. The
 * scan runs without it, so it still reports the repository's own setting. An empty `core.fsmonitor` means "no monitor" from
 * git 2.36 on (fsmonitor-settings.c, lookup_fsmonitor_settings), and in git 2.35.1 and older it is a hook command that
 * fails to start (fsmonitor.c, query_fsmonitor_hook). The value `false` would be run as a command there, and the old
 * built-in monitor of git 2.33 to 2.35 is switched off by `core.useBuiltinFSMonitor`. */
const NO_FSMONITOR = ["-c", "core.fsmonitor=", "-c", "core.useBuiltinFSMonitor=false"];

export interface GitReadonlyVerdict {
  safe: boolean;
  /** null when safe; a short description of the first problem found otherwise. */
  reason: string | null;
}

/** A finding that makes the directory unsafe; its message becomes the verdict reason. */
class Unsafe extends Error {}

const execFileAsync = promisify(execFile);

/** The absolute entries of PATH. An empty or relative entry means the current directory, which is the directory being
 * checked, so it is never used to find a program. */
function absolutePathEntries(): string[] {
  return (process.env.PATH ?? "").split(delimiter).filter((entry) => isAbsolute(entry));
}

/** The environment of this daemon without any GIT_* variable (they can redirect the git directory, work tree, index or config
 * files); HOME and XDG_CONFIG_HOME stay, so the global and system config and their includes still count. */
function probeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.toUpperCase().startsWith("GIT_")) env[key] = value;
  }
  env.PATH = absolutePathEntries().join(delimiter);
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_PAGER = "cat";
  return env;
}

/** The first executable `git` in an absolute PATH entry, resolved once per check. */
async function findGit(): Promise<string> {
  const name = process.platform === "win32" ? "git.exe" : "git";
  for (const entry of absolutePathEntries()) {
    const candidate = join(entry, name);
    try {
      if ((await stat(candidate)).isFile()) {
        await access(candidate, constants.X_OK);
        return candidate;
      }
    } catch {
      // not here
    }
  }
  throw new Unsafe("git is not available in any absolute PATH entry");
}

interface Probe {
  gitPath: string;
  /** How many more repositories may be checked. */
  left: number;
  /** Canonical git directories already checked, so a repository found twice counts once. */
  seen: Set<string>;
  /** Directories the module walks may still read. */
  dirsLeft: number;
  /** Directory entries the module walks may still examine. */
  entriesLeft: number;
  /** The clock of the walk deadline; a test replaces it. */
  now: () => number;
  /** The time (ms since the epoch) after which a module walk gives up. */
  deadline: number;
}

async function git(probe: Probe, dir: string, args: string[]): Promise<Buffer> {
  const { stdout } = await execFileAsync(probe.gitPath, args, {
    cwd: dir,
    env: probeEnv(),
    timeout: TIMEOUT_MS,
    encoding: "buffer",
    maxBuffer: MAX_OUTPUT,
  });
  return stdout;
}

/** Git exits 1 for "nothing matched"; any other failure is thrown on. */
async function gitOrNothing(probe: Probe, dir: string, args: string[]): Promise<Buffer> {
  try {
    return await git(probe, dir, args);
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return Buffer.alloc(0);
    throw error;
  }
}

/** Bytes as a string only when they survive the round trip; a path or value that does not is another one once decoded. */
function exactText(bytes: Buffer): string {
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) {
    throw new Unsafe("git gave a path or value that is not valid UTF-8");
  }
  return text;
}

/** A canonical path read as bytes, so a path that is not valid UTF-8 is refused instead of read as another path. */
export async function exactRealpath(path: string): Promise<string> {
  return exactText(await realpath(path, { encoding: "buffer" }));
}

function normalizeSeparators(path: string): string {
  if (sep === "\\") return path.replace(/[\\/]+/g, "\\");
  return path.replace(/\/+/g, "/");
}

function stripTrailingSep(path: string): string {
  const normalized = normalizeSeparators(path);
  const isFsRoot = sep === "\\" ? /^[A-Za-z]:\\$/ : /^\/$/;
  if (isFsRoot.test(normalized)) return normalized;
  return normalized.endsWith(sep) ? normalized.slice(0, -1) : normalized;
}

function splitRelativeSuffix(root: string, candidate: string): string[] | null {
  const cleanRoot = stripTrailingSep(root);
  const cleanCandidate = stripTrailingSep(candidate);
  const compareRoot = process.platform === "win32" ? cleanRoot.toLowerCase() : cleanRoot;
  const compareCandidate =
    process.platform === "win32" ? cleanCandidate.toLowerCase() : cleanCandidate;
  if (compareCandidate === compareRoot) return [];
  const prefix = compareRoot.endsWith(sep) ? compareRoot : `${compareRoot}${sep}`;
  if (!compareCandidate.startsWith(prefix)) return null;
  const rawPrefixLen = cleanRoot.endsWith(sep) ? cleanRoot.length : cleanRoot.length + sep.length;
  return cleanCandidate.slice(rawPrefixLen).split(sep);
}

async function resolveWithinRoot(
  canonicalRoot: string,
  workspacePath: string,
  segments: string[],
): Promise<string | null> {
  const pending = [...segments];
  let current = canonicalRoot;
  let hops = 0;
  while (pending.length > 0) {
    const segment = pending.shift()!;
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      const parent = dirname(current);
      if (!isPathInsideRoot(canonicalRoot, parent)) return null;
      current = parent;
      continue;
    }
    const next = join(current, segment);
    let stats;
    try {
      stats = await lstat(next);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") {
        throw new Unsafe("cwd does not exist");
      }
      throw new Unsafe("cwd could not be inspected");
    }
    if (stats.isSymbolicLink()) {
      hops += 1;
      if (hops > MAX_SYMLINK_HOPS) throw new Unsafe("too many symbolic links");
      const target = exactText(await readlink(next, { encoding: "buffer" }));
      if (isAbsolute(target)) {
        const rest =
          splitRelativeSuffix(canonicalRoot, target) ?? splitRelativeSuffix(workspacePath, target);
        if (rest === null) return null;
        current = canonicalRoot;
        pending.unshift(...rest);
      } else {
        pending.unshift(...target.split(sep === "\\" ? /[\\/]/ : "/"));
      }
      continue;
    }
    if (!stats.isDirectory()) {
      throw new Unsafe("cwd is not a directory");
    }
    current = next;
  }
  const real = await exactRealpath(current);
  return isPathInsideRoot(canonicalRoot, real) ? real : null;
}

/**
 * Resolves `cwd` to a canonical directory path inside one of `workspaceCwds` without ever
 * dereferencing or `stat`-ing paths outside an active workspace. Returns `null` when `cwd` is
 * outside every workspace (including via `..` or symlinks pointing outside).
 */
export async function resolveDirectoryWithinWorkspaces(
  cwd: string,
  workspaceCwds: readonly string[],
): Promise<string | null> {
  if (!cwd || !isAbsolute(cwd)) return null;
  const resolvedRoots = await Promise.all(
    workspaceCwds.map(async (workspacePath) => {
      const canonicalRoot = await exactRealpath(workspacePath).catch(() => null);
      return canonicalRoot === null ? null : { workspacePath, canonicalRoot };
    }),
  );
  for (const entry of resolvedRoots) {
    if (entry === null) continue;
    const segments =
      splitRelativeSuffix(entry.canonicalRoot, cwd) ??
      splitRelativeSuffix(entry.workspacePath, cwd);
    if (segments === null) continue;
    const resolved = await resolveWithinRoot(entry.canonicalRoot, entry.workspacePath, segments);
    if (resolved !== null) return resolved;
  }
  return null;
}

/** A one-line answer without the single newline git ends it with and without any other trimming. */
function oneLine(bytes: Buffer): string {
  const text = exactText(bytes);
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

/** `format.pretty` and `pretty.<name>` only verify signatures (spawning gpg/ssh-keygen) when they contain `%G` (including `%+G`, `%-G`, `% G`). */
function isSafePrettySetting(key: string, value: string): boolean {
  return (key === "format.pretty" || key.startsWith("pretty.")) && !/%[+ -]?G/.test(value);
}

/** One repository (`gitDir` names its git directory when `dir` is not a work tree): no setting runs a program or reaches a
 * network, except the standard git-lfs filter, and no index hook exists. */
async function assertRepositoryQuiet(probe: Probe, dir: string, gitDir?: string): Promise<void> {
  const target = gitDir ? [`--git-dir=${gitDir}`] : [];
  // With -z each entry is `key`, a newline, the value and a NUL, so a value holding a newline cannot pass for another one.
  const found = await gitOrNothing(probe, dir, [
    ...target,
    "config",
    "-z",
    "--get-regexp",
    RUNNING_SETTINGS,
  ]);
  for (const entry of exactText(found).split("\0").filter(Boolean)) {
    const at = entry.indexOf("\n");
    const key = at > 0 ? entry.slice(0, at) : entry;
    const value = at > 0 ? entry.slice(at + 1) : "";
    if (at <= 0 || (STANDARD_LFS.get(key) !== value && !isSafePrettySetting(key, value))) {
      throw new Unsafe(`git setting ${key} runs a program or reaches a network`);
    }
  }
  const hook = await hookPath(probe, dir, gitDir);
  try {
    await lstat(hook);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  throw new Unsafe(`${INDEX_HOOK} hook exists`);
}

/** Where git would run the index hook of the repository. Without `core.hooksPath` that is `<git dir>/hooks`. A relative
 * `core.hooksPath` is relative to the directory the hooks run in: the root of the work tree, or the git directory of a bare
 * repository (git-config(1) core.hooksPath, githooks(5) DESCRIPTION). A module repository has no `.git` to find that root
 * from, so it is read from its own `core.worktree` (relative to its git directory, git-config(1)) or `core.bare`; when
 * neither gives a directory that exists the answer is unsafe, as the base is not guessed. */
async function hookPath(probe: Probe, dir: string, gitDir?: string): Promise<string> {
  const target = gitDir ? [`--git-dir=${gitDir}`] : [];
  const configured = oneLine(
    await gitOrNothing(probe, dir, [...target, "config", "--type=path", "--get", "core.hooksPath"]),
  );
  // Paths are joined as text and never normalised, so the file system, not this code, follows `..` through a symlink, as it
  // does for git.
  if (!configured) {
    const hook = oneLine(
      await git(probe, dir, [...NO_FSMONITOR, ...target, "rev-parse", "--git-path", INDEX_HOOK]),
    );
    if (!hook) throw new Error("git gave no hook path");
    return isAbsolute(hook) ? hook : `${dir}/${hook}`;
  }
  // Only a POSIX absolute path or a plain relative one is joined as text; any other spelling (a drive, a backslash, a
  // non-ASCII or virtual-drive prefix, whitespace) is not interpreted here and is refused on every platform.
  if (configured.startsWith("/")) return `${configured}/post-index-change`;
  if (!/^[A-Za-z0-9._/-]+$/.test(configured)) {
    throw new Unsafe("core.hooksPath has characters this check does not accept");
  }
  const base = await hooksBase(probe, dir, gitDir);
  try {
    if (!(await stat(base)).isDirectory()) throw new Unsafe("the hooks base is not a directory");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Unsafe("the work tree of a repository with a relative core.hooksPath is missing");
    }
    throw error;
  }
  return `${base}/${configured}/post-index-change`;
}

/** The directory git runs hooks in, found by git itself: the work-tree root, or the git directory of a bare repository. A
 * module repository (`gitDir` given) has a work tree only through `core.worktree`; git resolves that path, and a
 * repository with neither that nor `core.bare` gives no answer, so it is unsafe. */
async function hooksBase(probe: Probe, dir: string, gitDir?: string): Promise<string> {
  if (!gitDir) {
    const top = oneLine(await git(probe, dir, [...NO_FSMONITOR, "rev-parse", "--show-toplevel"]));
    return top || (await gitDirOf(probe, dir));
  }
  const target = [`--git-dir=${gitDir}`];
  const config = async (type: string, key: string) =>
    oneLine(await gitOrNothing(probe, dir, [...target, "config", `--type=${type}`, "--get", key]));
  if ((await config("bool", "core.bare")) === "true") return gitDir;
  const unknown = new Unsafe(
    "the work tree of a module repository with a relative core.hooksPath is unknown",
  );
  if (!(await config("path", "core.worktree"))) throw unknown;
  let top = "";
  try {
    top = oneLine(
      await git(probe, dir, [...NO_FSMONITOR, ...target, "rev-parse", "--show-toplevel"]),
    );
  } catch {
    // git cannot find the work tree
  }
  if (!top) throw unknown;
  return exactRealpath(top);
}

/** Every checked-out submodule below `top` (a canonical path), found as git finds them: by the gitlink entries (mode 160000)
 * of the index, not by the `.gitmodules` file, which can be missing. A submodule whose directory resolves outside `top` is
 * unsafe. Each repository is checked once. */
async function assertSubmodulesQuiet(probe: Probe, top: string): Promise<void> {
  const listed = await git(probe, top, [...NO_FSMONITOR, "ls-files", "-s", "-z"]);
  const seenPaths = new Set<string>();
  let from = 0;
  while (from < listed.length) {
    let end = listed.indexOf(0, from);
    if (end < 0) end = listed.length;
    const entry = listed.subarray(from, end);
    from = end + 1;
    // `<mode> <object> <stage>` and a tab, then the path; only the gitlink entries are decoded.
    const tab = entry.indexOf(9);
    if (tab < 0 || !entry.subarray(0, 7).equals(Buffer.from("160000 "))) continue;
    const path = exactText(entry.subarray(tab + 1));
    if (!path || path.startsWith("/") || path.split("/").includes("..")) {
      throw new Unsafe("submodule path is not inside the repository");
    }
    // Unmerged submodules appear up to three times (stages 1, 2 and 3) with the same path.
    if (seenPaths.has(path)) continue;
    seenPaths.add(path);
    if (seenPaths.size > MAX_SUBMODULES) {
      throw new Unsafe(`more than ${MAX_SUBMODULES} submodules`);
    }
    // A submodule that is not checked out has no repository there and runs nothing.
    let sub: string;
    try {
      sub = await exactRealpath(join(top, path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (!isPathInsideRoot(top, sub)) throw new Unsafe("submodule resolves outside the repository");
    try {
      await lstat(join(sub, ".git"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    const subGitDir = await exactRealpath(await gitDirOf(probe, sub));
    if (probe.seen.has(subGitDir)) continue;
    probe.seen.add(subGitDir);
    spend(probe);
    await assertRepositoryQuiet(probe, sub);
    await assertSubmodulesQuiet(probe, sub);
  }
  await assertModulesQuiet(probe, top);
}

function spend(probe: Probe): void {
  probe.left -= 1;
  if (probe.left < 0) throw new Unsafe(`more than ${MAX_SUBMODULES} submodules`);
}

async function gitDirOf(probe: Probe, dir: string): Promise<string> {
  return oneLine(await git(probe, dir, [...NO_FSMONITOR, "rev-parse", "--absolute-git-dir"]));
}

async function gitCommonDirOf(probe: Probe, dir: string): Promise<string> {
  const raw = oneLine(await git(probe, dir, [...NO_FSMONITOR, "rev-parse", "--git-common-dir"]));
  return isAbsolute(raw) ? raw : join(dir, raw);
}

/** Every repository under `<git dir>/modules` (and `<common dir>/modules` in linked worktrees, plus nested ones under each
 * repository's own `modules`), also those no longer in the index: a historical diff or log can enter a submodule that is
 * checked out but absent from the current index. A name can hold slashes, so a directory without `HEAD` and `objects` is
 * searched further. Each one must resolve inside its owning git directory. */
async function assertModulesQuiet(probe: Probe, superproject: string): Promise<void> {
  const gitDir = await exactRealpath(await gitDirOf(probe, superproject));
  const commonDir = await exactRealpath(await gitCommonDirOf(probe, superproject));
  const expired = () => {
    if (probe.now() > probe.deadline) {
      throw new Unsafe(`the modules folder took more than ${MODULES_WALK_MS} ms to read`);
    }
  };
  const spendEntry = () => {
    expired();
    probe.entriesLeft -= 1;
    if (probe.entriesLeft < 0) {
      throw new Unsafe(`more than ${MAX_MODULE_ENTRIES} entries under the modules folder`);
    }
  };
  // A directory is read once per walk; reaching one again (a link back into the folder) is unsafe.
  const visited = new Set<string>();
  const walk = async (dir: string, rootDir: string): Promise<void> => {
    expired();
    probe.dirsLeft -= 1;
    if (probe.dirsLeft < 0)
      throw new Unsafe(`more than ${MAX_MODULE_DIRS} directories under the modules folder`);
    const names: string[] = [];
    try {
      for await (const entry of await opendir(dir)) {
        spendEntry();
        names.push(entry.name);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    const real = await exactRealpath(dir);
    if (!isPathInsideRoot(rootDir, real)) {
      throw new Unsafe("a module repository resolves outside the git directory");
    }
    if (visited.has(real))
      throw new Unsafe("a directory under the modules folder is reached twice");
    visited.add(real);
    if (names.includes("HEAD") && names.includes("objects")) {
      if (!probe.seen.has(real)) {
        probe.seen.add(real);
        spend(probe);
        await assertRepositoryQuiet(probe, real, real);
      }
      await walk(join(dir, "modules"), rootDir);
      return;
    }
    for (const name of names) {
      expired();
      if (name.includes("\uFFFD")) throw new Unsafe("a module name is not valid UTF-8");
      const child = join(dir, name);
      try {
        if (!(await stat(child)).isDirectory()) continue;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      await walk(child, rootDir);
    }
  };
  await walk(join(gitDir, "modules"), gitDir);
  if (commonDir !== gitDir) {
    await walk(join(commonDir, "modules"), commonDir);
  }
}

function describeFailure(error: unknown): string {
  if (error instanceof Unsafe) return error.message;
  const failure = error as {
    code?: unknown;
    killed?: unknown;
    message?: unknown;
  };
  if (failure.code === "ENOENT") return "git is not available or the directory does not exist";
  if (failure.killed === true) return `git did not answer within ${TIMEOUT_MS} ms`;
  return `git check failed: ${
    typeof failure.message === "string" ? failure.message.split("\n")[0] : "unknown error"
  }`;
}

/**
 * Whether reading in `dir` would run no program of git's: no such setting in the repository or in any checked-out
 * submodule or module repository under the git directory (`git status`, `git diff` and `git grep` use each one's own
 * config), and no `post-index-change` hook. `dir` must be a canonical absolute path. Git is run by an absolute path found
 * in the absolute PATH entries, without a shell, with a short timeout, with none of this daemon's GIT_* variables and with
 * the file monitor off. A match, an error, a timeout, a missing git, a path that is not valid UTF-8 and
 * more than 20 submodules all give `safe: false`. Nothing is cached: every call reads the repository again.
 */
export async function checkReadonlyGit(
  dir: string,
  now: () => number = Date.now,
): Promise<GitReadonlyVerdict> {
  try {
    if (!isAbsolute(dir)) throw new Unsafe("cwd must be an absolute path");
    const probe: Probe = {
      gitPath: await findGit(),
      left: MAX_SUBMODULES,
      seen: new Set(),
      dirsLeft: MAX_MODULE_DIRS,
      entriesLeft: MAX_MODULE_ENTRIES,
      now,
      deadline: now() + MODULES_WALK_MS,
    };
    const top = oneLine(await git(probe, dir, [...NO_FSMONITOR, "rev-parse", "--show-toplevel"]));
    await assertRepositoryQuiet(probe, dir);
    if (top) await assertSubmodulesQuiet(probe, await exactRealpath(top));
    return { safe: true, reason: null };
  } catch (error) {
    return { safe: false, reason: describeFailure(error) };
  }
}
