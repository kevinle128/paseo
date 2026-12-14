import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { forgeWebHost, normalizeHost, parseGitRemoteLocation } from "@getpaseo/protocol/git-remote";
import type { WorkspaceSubmodule } from "@getpaseo/protocol/messages";
import type { ForgeResolver } from "../services/forge-resolver.js";
import type { SshHostnameResolver } from "../utils/ssh-hostname.js";
import type { RunGitCommand } from "../utils/run-git-command.js";

/** Bounds the descriptor: a `.gitmodules` file is tracked content, not trusted input. */
export const MAX_SUBMODULES = 50;
/** A larger `.gitmodules` file is ignored rather than read. */
export const MAX_GITMODULES_BYTES = 64 * 1024;

export const GITMODULES_CONFIG_ARGS = [
  "--null",
  "--get-regexp",
  String.raw`^submodule\..*\.(path|url)$`,
];

export interface DeclaredSubmodule {
  name: string;
  path: string;
  url: string;
}

/**
 * Parses `git config --null --get-regexp` output for `.gitmodules`: `key\nvalue\0` records. The
 * name is the middle of the key because submodule names may contain dots.
 */
export function parseGitmodulesOutput(stdout: string): DeclaredSubmodule[] {
  const byName = new Map<string, { path?: string; url?: string }>();
  for (const record of stdout.split("\0")) {
    const separator = record.indexOf("\n");
    if (separator < 0) continue;
    const key = record.slice(0, separator);
    const value = record.slice(separator + 1);
    const match = /^submodule\.(.+)\.(path|url)$/s.exec(key);
    if (!match) continue;
    const name = match[1]!;
    const entry = byName.get(name) ?? {};
    entry[match[2] as "path" | "url"] = value;
    byName.set(name, entry);
  }
  const declared: DeclaredSubmodule[] = [];
  for (const [name, entry] of byName) {
    if (!entry.url) continue;
    declared.push({ name, path: entry.path ?? name, url: entry.url });
    if (declared.length >= MAX_SUBMODULES) break;
  }
  return declared;
}

/**
 * The remote without userinfo, rebuilt from its parsed form so that no spelling git accepts (an
 * extra slash after the scheme, a query) keeps a secret in it. Null when the url cannot be parsed
 * or still has userinfo. An scp-form `git@host:path` carries a login name, not a secret, unless
 * the name contains a `:`.
 */
export function stripRemoteCredentials(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim();
  if (!trimmed.includes("://") && !/^[a-z][a-z0-9+.-]*:\/+/i.test(trimmed)) {
    const scp = trimmed.replace(/^[^@/]*:[^@/]*@/, "git@");
    return /^[^@/:]+@[^@/:]+:[^@]+$/.test(scp) ? scp : null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:" && parsed.protocol !== "ssh:") {
    return null;
  }
  const rebuilt = `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  try {
    const check = new URL(rebuilt);
    if (
      check.username ||
      check.password ||
      rebuilt.slice(parsed.protocol.length + 2).includes("@")
    ) {
      return null;
    }
  } catch {
    return null;
  }
  return rebuilt;
}

// Git's rule: each `../` removes the last path component of the parent's remote, `./` stays.
function resolveRelativeUrl(relative: string, parentRemoteUrl: string): string | null {
  let base = parentRemoteUrl.trim().replace(/\/+$/, "");
  const isUrl = base.includes("://");
  let rest = relative;
  for (;;) {
    if (rest.startsWith("./")) {
      rest = rest.slice(2);
    } else if (rest.startsWith("../")) {
      const cut = isUrl
        ? lastUrlPathSeparator(base)
        : Math.max(base.lastIndexOf("/"), base.lastIndexOf(":"));
      if (cut < 0) return null;
      base = base[cut] === ":" ? base.slice(0, cut + 1) : base.slice(0, cut);
      rest = rest.slice(3);
    } else {
      break;
    }
  }
  if (!rest) return null;
  return base.endsWith(":") ? `${base}${rest}` : `${base}/${rest}`;
}

function lastUrlPathSeparator(url: string): number {
  const authorityEnd = url.indexOf("/", url.indexOf("://") + 3);
  return authorityEnd < 0 ? -1 : url.lastIndexOf("/");
}

/**
 * Absolute, credential-free remote of a submodule, or null when it cannot be resolved or is not a
 * remote the web can show (a local path, `file://`, an unparsable relative url).
 */
export function resolveSubmoduleRemoteUrl(
  url: string,
  parentRemoteUrl: string | null,
): string | null {
  const trimmed = url.trim();
  let absolute: string | null = trimmed;
  if (trimmed.startsWith("./") || trimmed.startsWith("../")) {
    absolute =
      parentRemoteUrl && parseGitRemoteLocation(parentRemoteUrl)
        ? resolveRelativeUrl(trimmed, parentRemoteUrl)
        : null;
  }
  if (!absolute) return null;
  const clean = stripRemoteCredentials(absolute);
  return clean && parseGitRemoteLocation(clean) ? clean : null;
}

function remoteHost(remoteUrl: string): string | null {
  const host = parseGitRemoteLocation(remoteUrl)?.host;
  return host ? normalizeHost(host) : null;
}

/**
 * The submodule list available without any network access. Cloud hosts and hosts an earlier
 * probe already identified resolve at once. Tracked `.gitmodules` content must not make the
 * daemon contact arbitrary hosts with the user's forge credentials, so only the host of the
 * workspace's own origin remote (which the user already uses) is listed for a probe. An scp or
 * ssh parent remote may name an SSH alias of that host, so every host is listed then, and
 * `resolveSubmodulesWithProbes` compares each against the parent's host after alias resolution.
 */
export function describeSubmodules(
  declared: readonly DeclaredSubmodule[],
  parentRemoteUrl: string | null,
  resolver: Pick<ForgeResolver, "resolveFromRemoteUrl">,
): { list: WorkspaceSubmodule[]; probeHosts: string[] } {
  const parentLocation = parentRemoteUrl ? parseGitRemoteLocation(parentRemoteUrl) : null;
  const parentHost = parentLocation ? normalizeHost(parentLocation.host) : null;
  const parentMayBeAlias =
    parentLocation?.transport === "scp" || parentLocation?.transport === "ssh";
  const probeHosts = new Set<string>();
  const list = declared.map((entry): WorkspaceSubmodule => {
    const remoteUrl = resolveSubmoduleRemoteUrl(entry.url, parentRemoteUrl);
    const submodule: WorkspaceSubmodule = { name: entry.name, path: entry.path };
    if (!remoteUrl) return submodule;
    submodule.remoteUrl = remoteUrl;
    const resolution = resolver.resolveFromRemoteUrl(remoteUrl);
    if (resolution) {
      submodule.forge = resolution.forge;
      submodule.forgeWeb = { host: forgeWebHost(resolution.forge, resolution.host) };
    } else {
      const host = remoteHost(remoteUrl);
      if (host && parentHost && (host === parentHost || parentMayBeAlias)) probeHosts.add(host);
    }
    return submodule;
  });
  return { list, probeHosts: [...probeHosts] };
}

export interface SubmoduleProbeContext {
  resolver: Pick<ForgeResolver, "resolveFromRemoteUrlAsync">;
  parentRemoteUrl: string | null;
  /** Resolves an SSH config alias to its HostName, like the forge resolver does before probing. */
  resolveSshHostname: SshHostnameResolver;
}

// The host a probe would reach: an scp or ssh remote goes through the SSH config first.
async function probedHost(
  remoteUrl: string,
  resolveSshHostname: SshHostnameResolver,
): Promise<string | null> {
  const location = parseGitRemoteLocation(remoteUrl);
  if (!location) return null;
  if (location.transport !== "scp" && location.transport !== "ssh") {
    return normalizeHost(location.host);
  }
  const resolved = await resolveSshHostname(location.host).catch(() => null);
  return normalizeHost(resolved ?? location.host);
}

/**
 * Resolves the entries `describeSubmodules` listed for a probe. A probe sends the user's forge
 * login to its host, so an entry is probed only when the host it would reach, after SSH alias
 * resolution, is the host the workspace's own remote reaches. Other entries are returned in
 * `skipped` and keep no forge. A failed probe leaves no forge either.
 */
export async function resolveSubmodulesWithProbes(
  list: readonly WorkspaceSubmodule[],
  probeHosts: readonly string[],
  context: SubmoduleProbeContext,
): Promise<{ list: WorkspaceSubmodule[]; skipped: string[] }> {
  const parentHost = context.parentRemoteUrl
    ? await probedHost(context.parentRemoteUrl, context.resolveSshHostname)
    : null;
  const skipped: string[] = [];
  const resolved = await Promise.all(
    list.map(async (submodule) => {
      const { remoteUrl } = submodule;
      if (submodule.forge || !remoteUrl) return submodule;
      const host = remoteHost(remoteUrl);
      if (!host || !probeHosts.includes(host)) return submodule;
      if ((await probedHost(remoteUrl, context.resolveSshHostname)) !== parentHost) {
        skipped.push(submodule.name);
        return submodule;
      }
      const resolution = await context.resolver
        .resolveFromRemoteUrlAsync(remoteUrl)
        .catch(() => null);
      if (!resolution) return submodule;
      return {
        ...submodule,
        forge: resolution.forge,
        forgeWeb: { host: forgeWebHost(resolution.forge, resolution.host) },
      };
    }),
  );
  return { list: resolved, skipped };
}

export type GitmodulesRead =
  | { kind: "absent" }
  | { kind: "content"; text: string }
  | { kind: "rejected"; reason: "not-a-regular-file" | "too-large" };

/**
 * The `.gitmodules` text of a checkout. Tracked content must not stall or exhaust the daemon, so
 * only a regular file (never a symlink, pipe or device) is opened, and no more than the cap is read.
 */
export async function readGitmodules(worktreeRoot: string): Promise<GitmodulesRead> {
  const file = join(worktreeRoot, ".gitmodules");
  try {
    const status = await lstat(file);
    if (!status.isFile()) return { kind: "rejected", reason: "not-a-regular-file" };
    if (status.size > MAX_GITMODULES_BYTES) return { kind: "rejected", reason: "too-large" };
  } catch {
    return { kind: "absent" };
  }
  try {
    // O_NOFOLLOW and O_NONBLOCK close the window between the check and the open.
    const handle = await open(
      file,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const opened = await handle.stat();
      if (!opened.isFile()) return { kind: "rejected", reason: "not-a-regular-file" };
      const buffer = Buffer.alloc(MAX_GITMODULES_BYTES + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead > MAX_GITMODULES_BYTES) return { kind: "rejected", reason: "too-large" };
      return { kind: "content", text: buffer.toString("utf8", 0, bytesRead) };
    } finally {
      await handle.close();
    }
  } catch {
    return { kind: "rejected", reason: "not-a-regular-file" };
  }
}

/** Parses the checkout's `.gitmodules` with git itself. A failure means no submodules. */
export async function loadDeclaredSubmodules(
  worktreeRoot: string,
  runGitCommand: RunGitCommand,
): Promise<DeclaredSubmodule[]> {
  try {
    const { stdout } = await runGitCommand(
      ["config", "-f", join(worktreeRoot, ".gitmodules"), ...GITMODULES_CONFIG_ARGS],
      { cwd: worktreeRoot, acceptExitCodes: [0, 1] },
    );
    return parseGitmodulesOutput(stdout);
  } catch {
    return [];
  }
}

/** Whether a probe could still identify the forge of an entry. */
export function hasUnresolvedProbe(
  list: readonly WorkspaceSubmodule[],
  probeHosts: readonly string[],
  skipped: readonly string[] = [],
): boolean {
  return list.some((submodule) => {
    if (submodule.forge || !submodule.remoteUrl || skipped.includes(submodule.name)) return false;
    const host = remoteHost(submodule.remoteUrl);
    return host !== null && probeHosts.includes(host);
  });
}
