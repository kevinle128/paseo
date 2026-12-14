import { FORGE_DEFINITIONS } from "@getpaseo/protocol/forge-manifest";
import { parseGitRemoteLocation } from "@getpaseo/protocol/git-remote";
import type { ForgeWeb, WorkspaceSubmodule } from "@getpaseo/protocol/messages";
import type { ForgeReferenceSigil } from "@/git/client-forge-module";
import { forgeFromRemoteUrl } from "@/git/forge";
import { getClientForgeLogicModule } from "@/git/forges";
import { buildForgeReferenceUrl, isValidRepoPath } from "@/git/forge-url";

/**
 * Shorthand references in prose, such as `#12`, `!12`, `plane#12` or `owner/repo#12`, resolved
 * against the workspace remote and the remotes of its submodules.
 */
export interface ForgeShorthand {
  /** Regex source for recognizing references in Markdown text, or null when none can match. */
  pattern: string | null;
  /**
   * Whether prose paths must not swallow a reference that has an unknown qualifier, such as
   * `unknown/group/repo#12`. True when the qualifiers are an explicit list.
   */
  guardsQualifiedPaths: boolean;
  /** Web URL for a recognized reference, or null. */
  resolve(text: string): string | null;
  /** Short label for a forge issue, pull request or merge request URL, or null. */
  labelUrl(url: string): string | null;
}

// Keep these in the syntax shared by JavaScript, ICU and java.util.regex: the
// pattern runs in the native Markdown engines too.
const REPO = String.raw`[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)+`;
const NUMBER = String.raw`[1-9][0-9]{0,8}`;
// A reference never continues a word, path, URL fragment or entity.
const BEFORE = String.raw`(?<![A-Za-z0-9_./@#!&-])`;
const AFTER = String.raw`(?![A-Za-z0-9_])`;
const REFERENCE = new RegExp(
  String.raw`^([A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*)?([#!])(${NUMBER})$`,
);
const QUALIFIER = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/;
const LABEL_SEGMENT = /^[A-Za-z0-9_.-]+$/;
const LABEL_NUMBER = /^[1-9][0-9]{0,8}$/;

interface Target {
  forge: string;
  remoteUrl: string;
  forgeWeb: ForgeWeb | null | undefined;
  /** Repository path on the forge, such as `kevinle128/plane`. */
  repo: string;
  /** Scheme, host and port of the forge's web site. */
  origin: string;
  sigils: ForgeReferenceSigil[];
}

function createTarget(
  forge: string,
  remoteUrl: string,
  forgeWeb: ForgeWeb | null | undefined,
): Target | null {
  const repo = parseGitRemoteLocation(remoteUrl)?.path;
  if (!repo) return null;
  const sigils = forgeSigils(forge).filter(
    (sigil) =>
      buildForgeReferenceUrl(forge, { remoteUrl, forgeWeb, repo, sigil, number: 1 }) !== null,
  );
  const sample = sigils[0]
    ? buildForgeReferenceUrl(forge, { remoteUrl, forgeWeb, repo, sigil: sigils[0], number: 1 })
    : null;
  if (!sample) return null;
  return { forge, remoteUrl, forgeWeb, repo, origin: new URL(sample).origin.toLowerCase(), sigils };
}

function lastSegment(repo: string): string {
  return repo.slice(repo.lastIndexOf("/") + 1);
}

function referenceUrl(
  target: Target,
  sigil: ForgeReferenceSigil,
  number: number,
  repo: string | null,
): string | null {
  return buildForgeReferenceUrl(target.forge, {
    remoteUrl: target.remoteUrl,
    forgeWeb: target.forgeWeb,
    repo,
    sigil,
    number,
  });
}

export function createForgeShorthand(input: {
  forge: string | null | undefined;
  remoteUrl: string | null | undefined;
  forgeWeb?: ForgeWeb | null;
  submodules?: readonly WorkspaceSubmodule[] | null;
}): ForgeShorthand {
  const forge = input.forge || forgeFromRemoteUrl(input.remoteUrl);
  const workspace =
    forge && input.remoteUrl ? createTarget(forge, input.remoteUrl, input.forgeWeb) : null;
  const submodules: Array<{ target: Target; keys: string[] }> = [];
  // What an unresolved submodule is called is not the workspace repository's to claim.
  const unlinkable: string[] = [];
  for (const submodule of input.submodules ?? []) {
    const target =
      submodule.forge && submodule.remoteUrl && submodule.forgeWeb?.host
        ? createTarget(submodule.forge, submodule.remoteUrl, submodule.forgeWeb)
        : null;
    if (target) {
      submodules.push({ target, keys: [submodule.name, submodule.path] });
      continue;
    }
    const repo = submodule.remoteUrl
      ? parseGitRemoteLocation(submodule.remoteUrl)?.path
      : undefined;
    unlinkable.push(submodule.name, submodule.path, ...(repo ? [repo, lastSegment(repo)] : []));
  }
  const hasSubmodules = (input.submodules?.length ?? 0) > 0;
  const qualifiers = buildQualifiers(workspace, submodules, unlinkable);
  return {
    pattern: buildPattern(workspace, qualifiers, hasSubmodules),
    guardsQualifiedPaths: hasSubmodules,
    resolve: (text) => resolveReference(text, workspace, qualifiers, hasSubmodules),
    labelUrl: createUrlLabeler([
      ...(workspace ? [workspace] : []),
      ...submodules.map((s) => s.target),
    ]),
  };
}

/** Qualifier to target. A qualifier that two different repositories claim is not kept. */
function buildQualifiers(
  workspace: Target | null,
  submodules: ReadonlyArray<{ target: Target; keys: string[] }>,
  unlinkable: readonly string[],
): Map<string, Target> {
  const claims = new Map<string, Target | null>();
  const claim = (key: string, target: Target) => {
    if (!QUALIFIER.test(key)) return;
    const previous = claims.get(key);
    claims.set(
      key,
      previous === undefined || (previous && targetId(previous) === targetId(target))
        ? (previous ?? target)
        : null,
    );
  };
  const entries = [
    ...(workspace ? [{ target: workspace, keys: [] as string[] }] : []),
    ...submodules,
  ];
  for (const { target, keys } of entries) {
    for (const key of [target.repo, lastSegment(target.repo), ...keys]) claim(key, target);
  }
  // A name that belongs to a submodule without a forge links nowhere, whoever else uses it.
  for (const key of unlinkable) claims.set(key, null);
  const qualifiers = new Map<string, Target>();
  for (const [key, target] of claims) {
    if (target) qualifiers.set(key, target);
  }
  return qualifiers;
}

function targetId(target: Target): string {
  return `${target.origin}\0${target.repo.toLowerCase()}`;
}

function escapeQualifier(qualifier: string): string {
  return qualifier.replace(/\./g, String.raw`\.`);
}

function buildPattern(
  workspace: Target | null,
  qualifiers: ReadonlyMap<string, Target>,
  hasSubmodules: boolean,
): string | null {
  const alternatives: string[] = [];
  if (hasSubmodules) {
    // Qualifiers that share a sigil set share an alternative; longest first.
    const bySigils = new Map<string, string[]>();
    for (const [qualifier, target] of qualifiers) {
      const sigils = target.sigils.join("");
      bySigils.set(sigils, [...(bySigils.get(sigils) ?? []), qualifier]);
    }
    const groups = [...bySigils].map(([sigils, names]) => ({
      sigils,
      names: names.sort((a, b) => b.length - a.length || a.localeCompare(b)),
    }));
    groups.sort((a, b) => b.names[0]!.length - a.names[0]!.length);
    for (const { sigils, names } of groups) {
      alternatives.push(`(?:${names.map(escapeQualifier).join("|")})[${sigils}]`);
    }
    if (workspace) alternatives.push(`[${workspace.sigils.join("")}]`);
  } else if (workspace) {
    // Without submodules the qualifier is any `owner/repo` (as before) or the workspace repo's name.
    const sigils = workspace.sigils.join("");
    const name = lastSegment(workspace.repo);
    // The name goes into a regex: a repository such as `c++` keeps only the `owner/repo` form.
    const nameAlternative = QUALIFIER.test(name) ? `|${escapeQualifier(name)}` : "";
    alternatives.push(`(?:${REPO}${nameAlternative})?[${sigils}]`);
  }
  if (alternatives.length === 0) return null;
  return `${BEFORE}(?:${alternatives.join("|")})${NUMBER}${AFTER}`;
}

function resolveReference(
  text: string,
  workspace: Target | null,
  qualifiers: ReadonlyMap<string, Target>,
  hasSubmodules: boolean,
): string | null {
  const match = REFERENCE.exec(text);
  if (!match) return null;
  const [, qualifier, sigil, digits] = match;
  const number = Number(digits);
  if (!qualifier) {
    return workspace ? referenceUrl(workspace, sigil as ForgeReferenceSigil, number, null) : null;
  }
  const target = qualifiers.get(qualifier);
  if (target) return referenceUrl(target, sigil as ForgeReferenceSigil, number, target.repo);
  // Any `owner/repo` stays on the workspace host while the checkout declares no submodules.
  if (!hasSubmodules && workspace && qualifier.includes("/")) {
    return referenceUrl(workspace, sigil as ForgeReferenceSigil, number, qualifier);
  }
  return null;
}

function forgeSigils(forge: string): ForgeReferenceSigil[] {
  const paths = getClientForgeLogicModule(forge)?.urlGrammar?.referencePaths ?? [];
  return paths.flatMap((path) => (path.sigil ? [path.sigil] : []));
}

const CLOUD_ORIGINS: ReadonlyMap<string, string> = new Map(
  FORGE_DEFINITIONS.flatMap((definition) => {
    const host = definition.cloudHosts?.[0];
    return host ? [[`https://${host.toLowerCase()}`, definition.id] as const] : [];
  }),
);

function createUrlLabeler(known: readonly Target[]): (url: string) => string | null {
  const forgeByOrigin = new Map(CLOUD_ORIGINS);
  for (const target of known) forgeByOrigin.set(target.origin, target.forge);
  const shortNames = new Map<string, number>();
  const knownRepos = new Map<string, string>();
  for (const target of known) {
    const id = targetId(target);
    if (knownRepos.has(id)) continue;
    knownRepos.set(id, lastSegment(target.repo));
    const name = lastSegment(target.repo).toLowerCase();
    shortNames.set(name, (shortNames.get(name) ?? 0) + 1);
  }
  return (url) => {
    const parsed = parseReferenceUrl(url);
    if (!parsed) return null;
    const forge = forgeByOrigin.get(parsed.origin);
    if (!forge) return null;
    const grammar = getClientForgeLogicModule(forge)?.urlGrammar;
    for (const path of grammar?.referencePaths ?? []) {
      const reference = splitReferencePath(parsed.pathname, path.infix, grammar?.nestedGroups);
      if (!reference) continue;
      const name = lastSegment(reference.repo);
      const isShort =
        knownRepos.has(`${parsed.origin}\0${reference.repo.toLowerCase()}`) &&
        shortNames.get(name.toLowerCase()) === 1;
      return `${isShort ? name : reference.repo}${path.sigil ?? "#"}${reference.digits}`;
    }
    return null;
  };
}

/** Origin and path of an http(s) URL that is already in its final form, without credentials. */
function parseReferenceUrl(url: string): { origin: string; pathname: string } | null {
  if (url.includes("?") || url.includes("#")) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (parsed.username || parsed.password) return null;
  const origin = parsed.origin.toLowerCase();
  // The parser resolves `..` and re-encodes; only a URL that is already in its final form counts.
  if (url.slice(origin.length) !== parsed.pathname) return null;
  return { origin, pathname: parsed.pathname };
}

// A repository is `owner/repo`; only a forge with nested groups allows more segments, so a tree
// or branch URL that ends in `/pull/12` is not read as a reference.
function splitReferencePath(
  pathname: string,
  infix: string,
  nestedGroups = false,
): { repo: string; digits: string } | null {
  const at = pathname.lastIndexOf(infix);
  if (at <= 1) return null;
  const repo = pathname.slice(1, at);
  const digits = pathname.slice(at + infix.length);
  const segments = repo.split("/");
  const valid =
    LABEL_NUMBER.test(digits) &&
    (nestedGroups ? segments.length >= 2 : segments.length === 2) &&
    isValidRepoPath(repo) &&
    segments.every((segment) => LABEL_SEGMENT.test(segment) && segment !== "-");
  return valid ? { repo, digits } : null;
}
