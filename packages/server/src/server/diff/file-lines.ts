import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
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

const READ_CHUNK_BYTES = 64 * 1024;

/**
 * Reads the checked file through one handle. The caller's checks run on pathnames, so a file or
 * parent swapped in between could lead elsewhere: the handle must still be the contained file,
 * and the byte ceiling applies to what is read, not to the size seen before opening.
 */
async function readContainedFile(input: {
  realRoot: string;
  realFile: string;
  path: string;
}): Promise<string | null> {
  // O_NONBLOCK keeps a FIFO swapped in after the checks from blocking the open; the
  // regular-file check on the handle then rejects it.
  const handle = await open(
    input.realFile,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const opened = await handle.stat();
    if (!opened.isFile()) return null;
    const [now, nowReal] = await Promise.all([lstat(input.realFile), realpath(input.realFile)]);
    if (now.dev !== opened.dev || now.ino !== opened.ino) return null;
    if (!isPathInsideRoot(input.realRoot, nowReal)) return null;
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const buffer = Buffer.alloc(READ_CHUNK_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > MAX_WORKTREE_FILE_BYTES)
        throw new DiffReadError("INVALID_COMPARE", `File too large: ${input.path}`);
      chunks.push(buffer.subarray(0, bytesRead));
    }
    return Buffer.concat(chunks, total).toString("utf8");
  } finally {
    await handle.close();
  }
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
    return await readContainedFile({ realRoot, realFile, path });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // ELOOP: the file became a symlink after the checks; O_NOFOLLOW refuses it.
    if (code === "ENOENT" || code === "ELOOP") return null;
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
