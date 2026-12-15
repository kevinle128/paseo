import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

const TOKEN_FILE_NAME = "antigravity-oauth-token";

/** The file agy reads its sign-in from, resolved the same way the usage report finds agy's store. */
export function signInTokenPath(env: Readonly<Record<string, string | undefined>>): string {
  const directory =
    env.ANTIGRAVITY_HOME ?? path.join(env.HOME ?? homedir(), ".gemini", "antigravity-cli");
  return path.join(path.resolve(directory), TOKEN_FILE_NAME);
}

/**
 * When the sign-in file last changed, in epoch milliseconds, or null when there is none.
 * It reads file metadata only; the token itself is never opened.
 */
export async function signInChangedAt(
  env: Readonly<Record<string, string | undefined>>,
): Promise<number | null> {
  try {
    return (await stat(signInTokenPath(env))).mtimeMs;
  } catch {
    return null;
  }
}
