import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { DiffEndpoint } from "@getpaseo/protocol/messages";
import { readGitFileContentAtRef } from "../../utils/git-file-contents.js";
import { isPathInsideRoot } from "../../utils/path.js";
import { runGitCommand } from "../../utils/run-git-command.js";
import { DiffReadError, worktreeRoot } from "./git.js";

export const MAX_FILE_LINES_PER_READ = 2000;
// Matches the ceiling the Git-backed reader applies to `git show` output.
export const MAX_WORKTREE_FILE_BYTES = 20 * 1024 * 1024;

export interface FileLinesInput {
  cwd: string;
  endpoint: DiffEndpoint;
  path: string;
  startLine: number;
  endLine: number;
}

// The index is read with `git show :path`, which never writes it.
async function readEndpointContent(input: FileLinesInput): Promise<string | null> {
  const { cwd, endpoint, path } = input;
  if (endpoint.kind === "empty") return null;
  if (endpoint.kind === "index") return readGitFileContentAtRef(cwd, "", path);
  if (endpoint.kind === "rev") {
    const resolved = await runGitCommand(
      ["rev-parse", "--verify", "--end-of-options", `${endpoint.rev}^{commit}`],
      { cwd, acceptExitCodes: [0, 128] },
    );
    if (resolved.exitCode !== 0)
      throw new DiffReadError("REF_NOT_FOUND", `Revision not found: ${endpoint.rev}`);
    return readGitFileContentAtRef(cwd, resolved.stdout.trim(), path);
  }
  const root = await worktreeRoot(cwd);
  const absolutePath = join(root, path);
  try {
    // A symlink target can sit outside the checkout; its diff body is the link text anyway.
    const stats = await lstat(absolutePath);
    if (!stats.isFile()) return null;
    // A symlinked parent directory can also lead outside the checkout.
    const [realRoot, realFile] = await Promise.all([realpath(root), realpath(absolutePath)]);
    if (!isPathInsideRoot(realRoot, realFile)) return null;
    if (stats.size > MAX_WORKTREE_FILE_BYTES)
      throw new DiffReadError("INVALID_COMPARE", `File too large: ${path}`);
    return await readFile(absolutePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function readDiffFileLines(input: FileLinesInput): Promise<string[]> {
  const { path, startLine, endLine } = input;
  if (path.length === 0 || isAbsolute(path) || path.split(/[\\/]/).includes("..")) {
    throw new DiffReadError("INVALID_COMPARE", `Invalid path: ${path}`);
  }
  if (endLine < startLine || endLine - startLine + 1 > MAX_FILE_LINES_PER_READ) {
    throw new DiffReadError("INVALID_COMPARE", "Invalid line range");
  }
  const content = await readEndpointContent(input);
  if (content === null) return [];
  const lines = content.split("\n");
  // A trailing newline ends the last line; it does not start another.
  if (lines.at(-1) === "") lines.pop();
  return lines.slice(startLine - 1, endLine);
}
