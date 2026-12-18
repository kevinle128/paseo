import { promises as fs } from "node:fs";

// A thin .cmd trampoline that delegates to the bundled shim. Only the app install path is baked
// in — internal details (asar layout, entrypoint scripts) live in the bundled shim and update with
// the app.
export function buildCmdTrampoline(shimPath: string): string {
  return [
    "@echo off",
    `set "BUNDLED_CLI=${shimPath}"`,
    `if not exist "%BUNDLED_CLI%" (`,
    `  echo Paseo CLI not found at %BUNDLED_CLI% — is Paseo installed? 1>&2`,
    `  exit /b 1`,
    `)`,
    `call "%BUNDLED_CLI%" %*`,
    `exit /b %errorlevel%`,
  ].join("\r\n");
}

export async function migrateWindowsTrampoline(target: string, shim: string): Promise<void> {
  const file = await fs.lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (!file?.isFile()) return;

  const content = await fs.readFile(target, "utf8");
  const previous = content.match(/^@echo off\r\nset "BUNDLED_CLI=([^"\r\n]+)"/)?.[1];
  if (!previous || previous === shim || content !== buildCmdTrampoline(previous)) return;
  if (!/^[a-z]:\\.*\\resources\\bin\\paseo\.cmd$/i.test(previous)) return;
  try {
    await fs.access(previous);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await fs.writeFile(target, buildCmdTrampoline(shim));
  }
}
