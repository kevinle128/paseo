import { TTLCache } from "@isaacs/ttlcache";
import { isGitVersionAtLeast, readGitVersion } from "./git-version.js";
import { execCommand } from "./spawn.js";

const SETTING_TTL_MS = 60_000;
const settings = new TTLCache<string, Promise<boolean>>({ ttl: SETTING_TTL_MS, max: 1_000 });

/**
 * Whether git may use its built-in file monitor in `cwd`: the user set `core.fsmonitor` to true.
 *
 * Any other value names a program that a repository could make the daemon run, so callers must pass
 * an explicit true or false to git and never leave the repository's own value in place. Git has the
 * built-in monitor on macOS and Windows since 2.37; elsewhere `true` could be run as a command.
 */
export async function readBuiltInFsmonitorSetting(cwd: string): Promise<boolean> {
  if (process.platform !== "darwin" && process.platform !== "win32") return false;
  if (!isGitVersionAtLeast(await readGitVersion(), [2, 37])) return false;
  let setting = settings.get(cwd);
  if (!setting) {
    setting = execCommand(
      "git",
      ["-c", "safe.bareRepository=explicit", "config", "--type=bool", "--get", "core.fsmonitor"],
      { cwd, shell: false, timeout: 5_000 },
    ).then(
      ({ stdout }) => stdout.trim() === "true",
      // Not set, or a path to a program, which is not a boolean.
      () => false,
    );
    settings.set(cwd, setting);
  }
  return setting;
}
