import { pluginOverviewUrl } from "@getpaseo/protocol/plugin-overview";
import { classifyAssistantFileLink } from "@/assistant-file-links";
import { ASSISTANT_FILE_EXTENSIONS } from "@/assistant-file-links/extensions";
import { normalizeMarkdownHtml } from "./html";
import { adaptMarkdownMath, isOffsetInRanges } from "./math";
import { gfmTable } from "micromark-extension-gfm-table";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import type { AssistantFileLinkSource } from "@/assistant-file-links";
import { decodeString } from "micromark-util-decode-string";
import { fromMarkdown } from "mdast-util-from-markdown";
import type { Link, Nodes, Paragraph, PhrasingContent, Root } from "mdast";

// CJK, fullwidth and typographic punctuation (、。，：（）【】「」“”…) ends bare URLs and prose
// paths; CJK letters do not.
const PUNCTUATION_BOUNDARY_RANGES: readonly (readonly [number, number])[] = [
  [0x2018, 0x2019],
  [0x201c, 0x201d],
  [0x2026, 0x2026],
  [0x3000, 0x3003],
  [0x3008, 0x3011],
  [0x3014, 0x301f],
  [0xff01, 0xff0f],
  [0xff1a, 0xff20],
  [0xff3b, 0xff40],
  [0xff5b, 0xff65],
];

function formatCharacterRanges(ranges: readonly (readonly [number, number])[]): string {
  const escape = (codePoint: number) =>
    `\\u${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;
  return ranges
    .map(([start, end]) => (start === end ? escape(start) : `${escape(start)}-${escape(end)}`))
    .join("");
}

/** The parts of `from`..`to` that no excluded range covers. */
function subtractCharacterRanges(
  from: number,
  to: number,
  excluded: readonly (readonly [number, number])[],
): [number, number][] {
  const kept: [number, number][] = [];
  let next = from;
  for (const [start, end] of excluded) {
    if (start > next) kept.push([next, start - 1]);
    next = end + 1;
  }
  if (next <= to) kept.push([next, to]);
  return kept;
}

const URL_BOUNDARY = formatCharacterRanges(PUNCTUATION_BOUNDARY_RANGES);
// Non-ASCII characters a path can contain: everything from U+0080 except boundary punctuation.
const PATH_NON_ASCII = formatCharacterRanges(
  subtractCharacterRanges(0x80, 0xffff, PUNCTUATION_BOUNDARY_RANGES),
);

// Keep this regex in the syntax shared by JavaScript, ICU and java.util.regex.
// The Unicode flag makes Metro expand it to escapes rejected by native engines.
const PATH_CHARACTER = String.raw`[a-zA-Z0-9${PATH_NON_ASCII}_@.%+-]`;
const PATH_LETTER = String.raw`[a-zA-Z]`;
const PATH_SEGMENT = String.raw`${PATH_CHARACTER}*[a-zA-Z0-9${PATH_NON_ASCII}_@%+-]`;
const LINE_SUFFIX = String.raw`(?::\d+(?::\d+)?(?:-\d+(?::\d+)?)?)?`;
const FILE_EXTENSIONS = [...ASSISTANT_FILE_EXTENSIONS]
  .map((extension) => extension.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`))
  .join("|");
const PATH_PREFIX = String.raw`(?:[A-Za-z]:[\\/]|\.{0,2}\/|~\/)`;
const HAS_PATH_LETTER = String.raw`(?=${PATH_CHARACTER}*(?:[\\/]${PATH_CHARACTER}*)*${PATH_LETTER})`;
const SEPARATED_PATH = String.raw`${PATH_SEGMENT}(?:[\\/]${PATH_SEGMENT})+`;
const FILE_NAME = String.raw`${PATH_SEGMENT}\.(?:${FILE_EXTENSIONS})`;
// Bare prose paths need a known extension, a line suffix, or at least two separators.
const PROSE_PATH = String.raw`(?:${PATH_PREFIX}${HAS_PATH_LETTER}${SEPARATED_PATH}|${HAS_PATH_LETTER}(?:${PATH_SEGMENT}(?:[\\/]${PATH_SEGMENT})*[\\/]${FILE_NAME}|${PATH_SEGMENT}(?:[\\/]${PATH_SEGMENT}){2,}|${SEPARATED_PATH}(?=:)))`;

function createTextPattern(
  path: string,
  forgeReferencePattern?: string,
  guardQualifiedPaths = false,
): RegExp {
  // Forge references come before paths so `group/project#12` is not read as a path.
  const forgeReference = forgeReferencePattern ? `|${forgeReferencePattern}` : "";
  // A qualifier the workspace does not know is plain text; without this guard its path part,
  // such as `unknown/group/repo` in `unknown/group/repo#12`, would link as a file.
  const referenceGuard = guardQualifiedPaths ? String.raw`(?![#!][1-9])` : "";
  // The native adapter mistakes a literal + in lookbehind for a quantifier; use its hex escape.
  return new RegExp(
    String.raw`(?:${BARE_URL}${forgeReference}|(?<![a-zA-Z0-9${PATH_NON_ASCII}_@.%\x2b~:/\\-])(?:${path}|${FILE_NAME})${LINE_SUFFIX}(?![a-zA-Z0-9${PATH_NON_ASCII}_@%+:/\\-]|\.${PATH_CHARACTER})${referenceGuard})`,
    "g",
  );
}

// Matches bare URLs that MD4C does not autolink, like single-label or bracketed hosts.
// Quotes and unbalanced closing parentheses end the URL. Trailing sentence punctuation stays outside.
const URL_CHARACTER = String.raw`[^\s<>()"'\x60${URL_BOUNDARY}]`;
const URL_GROUP = String.raw`\(${URL_CHARACTER}*\)`;
const BARE_URL = String.raw`https?://(?:${URL_CHARACTER}|${URL_GROUP})*(?:[^\s<>()"'\x60.,;:!?${URL_BOUNDARY}]|${URL_GROUP})`;

const BARE_URL_PATTERN = new RegExp(BARE_URL, "g");
const TEXT_PATTERN = createTextPattern(PROSE_PATH);
// One entry per distinct workspace forge remote; reuse keeps the engine's regex identity stable.
const textPatternsByForgeReference = new Map<string, RegExp>();
function textPattern(forgeReferencePattern?: string, guardQualifiedPaths = false): RegExp {
  if (!forgeReferencePattern && !guardQualifiedPaths) return TEXT_PATTERN;
  const key = `${guardQualifiedPaths ? "guarded" : "open"}\0${forgeReferencePattern ?? ""}`;
  let pattern = textPatternsByForgeReference.get(key);
  if (!pattern) {
    pattern = createTextPattern(PROSE_PATH, forgeReferencePattern, guardQualifiedPaths);
    textPatternsByForgeReference.set(key, pattern);
  }
  return pattern;
}

// External/https-only Markdown links only what its author wrote as an https URL,
// plus optional forge shorthand when the caller enables it.
const HTTPS_BARE_URL = BARE_URL.replace("https?", "https");
const HTTPS_TEXT_PATTERN = new RegExp(HTTPS_BARE_URL, "g");
const HTTPS_INLINE_CODE_PATTERN = /^https:\/\/[^\s<>]+$/;
const httpsTextPatternsByForgeReference = new Map<string, RegExp>();

function httpsTextPattern(forgeReferencePattern?: string): RegExp {
  if (!forgeReferencePattern) return HTTPS_TEXT_PATTERN;
  let pattern = httpsTextPatternsByForgeReference.get(forgeReferencePattern);
  if (!pattern) {
    pattern = new RegExp(String.raw`(?:${HTTPS_BARE_URL}|${forgeReferencePattern})`, "g");
    httpsTextPatternsByForgeReference.set(forgeReferencePattern, pattern);
  }
  return pattern;
}

export type MarkdownDestinations = "host" | "https" | "none";

// A recognition pattern that matches nothing: no text or inline code becomes a link.
const NEVER_MATCH_TEXT = /(?!)/g;
const NEVER_MATCH_INLINE_CODE = /(?!)/;

function linkMetadata(
  inlineCodePaths: ReadonlySet<string>,
  forgeReferencePattern?: string,
  guardQualifiedPaths = false,
) {
  // The engine accepts regexes on both platforms. Classify complete code spans
  // first, then pass literal matches rather than maintaining a second path grammar.
  const alternatives = [...inlineCodePaths].map((path) =>
    path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
  return {
    linkRecognition: {
      text: textPattern(forgeReferencePattern, guardQualifiedPaths),
      inlineCode: new RegExp(
        String.raw`^(?:https?://[^\s<>]+${alternatives.length ? `|${alternatives.join("|")}` : ""})$`,
      ),
    },
    linkSource: markdownLinkSource,
  };
}

function collectInlineCodePaths(
  source: string,
  workspaceRoot?: string,
  commandNames?: ReadonlySet<string>,
): ReadonlySet<string> {
  const paths = new Set<string>();
  const previousEnds = new Map<number, number>();
  // Collect candidates between consecutive runs of equal length. The engine owns
  // Markdown context (escapes, fences, authored links); extra candidates are harmless
  // because recognition only applies to complete Code nodes. This avoids an AST
  // parse on every streaming reveal, including updates inside long code fences.
  for (const match of source.matchAll(/`+/g)) {
    const length = match[0].length;
    const previousEnd = previousEnds.get(length);
    previousEnds.set(length, match.index + length);
    if (previousEnd === undefined) continue;
    let value = source.slice(previousEnd, match.index).replace(/\r\n?|\n/g, " ");
    // CommonMark code spans replace line endings and strip one surrounding space.
    if (value.startsWith(" ") && value.endsWith(" ") && /[^ ]/.test(value)) {
      value = value.slice(1, -1);
    }
    const classification = classifyAssistantFileLink(value, { workspaceRoot });
    if (
      (classification && classification.kind !== "external") ||
      (value.startsWith("/") && commandNames?.has(value.slice(1)))
    )
      paths.add(value);
  }
  return paths;
}

type LinkSourceType = "markdown" | "text" | "inline-code";

export function markdownLinkSource(
  url: string,
  sourceType?: LinkSourceType,
): AssistantFileLinkSource {
  if (sourceType === "inline-code") return { href: url, text: url, sourceType };
  if (sourceType === "text") return { href: url, text: url, markup: "linkify" };
  return { href: url, text: url };
}

/**
 * Link recognition classifies matches as `text` or `inline-code`. The renderer
 * classifies parser autolinks such as `www.example.com` as `markdown`.
 */
export function isRecognizedLink(link: { sourceType?: LinkSourceType }): boolean {
  return link.sourceType === "text" || link.sourceType === "inline-code";
}

// Generated by scripts/generate-markdown-image-placeholder.mjs; reserves the image box.
export const PENDING_MARKDOWN_IMAGE =
  "data:image/png;base64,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";

export interface MarkdownImage {
  source: string;
  alt: string;
  title: string | null;
  start: number;
  end: number;
}

function workspaceHoverTitle(link: Link, markup: string, workspaceRoot?: string): string | null {
  if (link.title !== null || !workspaceRoot || !link.url.startsWith(`${workspaceRoot}/`))
    return null;
  // mdast represents both missing titles and authored empty titles as null.
  if (/\s(?:""|''|\(\))\s*\)$/.test(markup)) return null;
  return link.url.slice(workspaceRoot.length + 1);
}

// Only a link into the workspace gets an edit, its hover title. A link's URL differs from its
// source text only by backslash escapes and character references, and `&` already takes the parse.
function mayLinkIntoWorkspace(source: string, workspaceRoot?: string): boolean {
  if (!workspaceRoot || !source.includes("](")) return false;
  return source.includes(`${workspaceRoot}/`) || source.includes("\\");
}

/** Preserve source spelling; adapt workspace images, spoiler delimiters, and entity text. */
export function prepareMarkdownSource(
  source: string,
  workspaceRoot?: string,
  options: {
    supportsSvg?: boolean;
    commandNames?: ReadonlySet<string>;
    /** Regex source for forge references such as `#12`; see `@/git/forge-shorthand`. */
    forgeReferencePattern?: string;
    /** Whether prose paths must not swallow a forge reference with an unknown qualifier. */
    forgeReferenceGuardsPaths?: boolean;
    /**
     * Short label for a full forge issue or change request URL in prose, or null to leave it. The
     * URL becomes a link with that label and keeps its address. Host destinations only.
     */
    forgeUrlLabel?: (url: string) => string | null;
    /** The source is still arriving: a URL at its very end may be incomplete and keeps its text. */
    streaming?: boolean;
    /**
     * Allowed link and image destinations:
     * - `"host"` (default): host/workspace file links, host images, and web URLs.
     * - `"https"`: absolute `https://` links and images only (the registry overview contract);
     *   nothing is recognized as a local file path.
     * - `"none"`: nothing loads or acts. Links show their text, images their alt text, nothing is
     *   recognized as a link, and a mermaid fence is plain code. For files the user did not write.
     */
    destinations?: MarkdownDestinations;
  } = {},
) {
  source = normalizeMarkdownHtml(source);
  const { source: adaptedSource, mathRanges } = adaptMarkdownMath(source);
  source = adaptedSource;
  const images: MarkdownImage[] = [];
  let tree: Root | undefined;
  const getTree = () =>
    (tree ??= fromMarkdown(source, {
      extensions: [gfmTable()],
      mdastExtensions: [gfmTableFromMarkdown()],
    }));
  const httpsOnly = options.destinations === "https";
  const inert = options.destinations === "none";
  // Both modes treat every destination as foreign: no workspace path is ever recognized.
  const foreignDestinations = httpsOnly || inert;
  const metadata = destinationMetadata();
  function destinationMetadata() {
    if (inert) {
      return {
        linkRecognition: { text: NEVER_MATCH_TEXT, inlineCode: NEVER_MATCH_INLINE_CODE },
        linkSource: markdownLinkSource,
      };
    }
    if (httpsOnly) {
      return {
        linkRecognition: {
          text: httpsTextPattern(options.forgeReferencePattern),
          inlineCode: HTTPS_INLINE_CODE_PATTERN,
        },
        linkSource: markdownLinkSource,
      };
    }
    return linkMetadata(
      collectInlineCodePaths(source, workspaceRoot, options.commandNames),
      options.forgeReferencePattern,
      options.forgeReferenceGuardsPaths,
    );
  }
  const edits: { start: number; end: number; text: string }[] = [];
  const forgeUrlLabel = foreignDestinations ? undefined : options.forgeUrlLabel;
  // Bare URLs in source[start, end) that get a short label, by source offset.
  function findLabelledUrls(start: number, end: number, endsSpan = false) {
    const found: { start: number; end: number; url: string; label: string }[] = [];
    if (!forgeUrlLabel) return found;
    for (const match of source.slice(start, end).matchAll(BARE_URL_PATTERN)) {
      const from = start + match.index;
      const to = from + match[0].length;
      if (isOffsetInRanges(from, mathRanges)) continue;
      // A URL at the end of the arriving source may still grow. The streaming stabilizer closes an
      // open emphasis span after it, so closing markers alone do not end it.
      if (options.streaming && /^[*_~]*$/.test(source.slice(to))) continue;
      // A URL that ends its text node right before more markup may continue in the next node.
      // The closing marker of an emphasis span that holds the URL ends it as well.
      if (to === end && end < source.length && !endsSpan && !/\s/.test(source[end]!)) continue;
      const label = forgeUrlLabel(match[0]);
      if (label) found.push({ start: from, end: to, url: match[0], label });
    }
    return found;
  }
  // A cheap pre-check on the raw source, before any parse. A URL that fills an emphasis span is
  // still followed by its closing markers here, so they are tried both ways.
  function hasLabelableUrl() {
    if (!forgeUrlLabel || !source.includes("http")) return false;
    for (const match of source.matchAll(BARE_URL_PATTERN)) {
      if (forgeUrlLabel(match[0]) || forgeUrlLabel(match[0].replace(/[*_~]+$/, ""))) return true;
    }
    return false;
  }
  if (
    !source.includes("![") &&
    !source.includes("||") &&
    !source.includes("&") &&
    // Match content, header, and delimiter lines; quote-only lines count as blank.
    !/^[\t >]*[^\t >\r\n][^\r\n]*(?:\r\n|\r|\n)[^\r\n]+(?:\r\n|\r|\n)(?=[\t >:|-]*\|)[\t >|]*:?-[-\t :|]*$/m.test(
      source,
    ) &&
    !(!foreignDestinations && mayLinkIntoWorkspace(source, workspaceRoot)) &&
    !(foreignDestinations && /\]|<[a-z]+:/i.test(source)) &&
    !hasLabelableUrl()
  ) {
    return { images, ...metadata, render: () => source };
  }

  const definitions = new Map<string, { url: string; title?: string | null }>();
  function definitionsIn(node: Nodes) {
    if (node.type === "definition" && !definitions.has(node.identifier))
      definitions.set(node.identifier, node);
    if ("children" in node) node.children.forEach(definitionsIn);
  }
  definitionsIn(getTree());
  function collectImage(
    node: Extract<Nodes, { type: "image" | "imageReference" }>,
    start: number,
    end: number,
  ) {
    const target = node.type === "image" ? node : definitions.get(node.identifier);
    if (
      inert ||
      (httpsOnly && !pluginOverviewUrl(target?.url)) ||
      (target &&
        options.supportsSvg === false &&
        /(?:\.svg(?:[?#]|$)|^data:image\/svg\+xml)/i.test(target.url))
    ) {
      edits.push({ start, end, text: escapeMarkdownText(node.alt ?? "") });
      return;
    }
    if (target)
      images.push({
        source: target.url,
        alt: node.alt ?? "",
        title: target.title ?? null,
        start,
        end,
      });
  }
  // Line boundaries already turned into paragraph breaks, by offset of their newline.
  const splitBoundaries = new Set<number>();
  function isImageLike(node: PhrasingContent): boolean {
    if (node.type === "image" || node.type === "imageReference") return true;
    return (
      (node.type === "link" || node.type === "linkReference") &&
      node.children.length === 1 &&
      isImageLike(node.children[0])
    );
  }
  // An image alone on its line becomes its own paragraph, so every platform renders
  // it as a block. The library only treats sole-child paragraph images as blocks;
  // with hardSoftBreaks every newline is a break node, which made these inline.
  function splitStandaloneImages(paragraph: Paragraph, start: number, end: number) {
    for (const child of paragraph.children) {
      const childStart = child.position?.start.offset;
      const childEnd = child.position?.end.offset;
      if (childStart === undefined || childEnd === undefined || !isImageLike(child)) continue;
      // Splitting would break the math block open and let the image parse outside it.
      if (inert && isOffsetInRanges(childStart, mathRanges)) continue;
      const lineStart = source.lastIndexOf("\n", childStart - 1) + 1;
      const newline = source.indexOf("\n", childEnd);
      const lineEnd = newline === -1 ? source.length : newline;
      const prefix = source.slice(lineStart, childStart);
      const suffix = source.slice(childEnd, lineEnd);
      const aloneBefore = childStart === start || /^[\s>]*$/.test(prefix);
      const aloneAfter = /^\s*\\?$/.test(suffix);
      if (!aloneBefore || !aloneAfter) continue;
      // Continuation lines inside quotes and lists keep their quote markers on the blank line.
      const blank = prefix.replace(/[^>]/g, " ").trimEnd();
      const split = (boundary: number) => {
        if (splitBoundaries.has(boundary)) return;
        splitBoundaries.add(boundary);
        // A trailing backslash was a hard break; at a paragraph end it would render literally.
        const cut = source[boundary - 1] === "\\" ? boundary - 1 : boundary;
        edits.push({ start: cut, end: boundary + 1, text: `\n${blank}\n` });
      };
      if (lineStart > start) split(lineStart - 1);
      if (lineEnd < end) split(lineEnd);
    }
  }
  // A link keeps its label and loses the brackets and destination around it, so edits inside the
  // label still apply.
  function dropDestination(
    node: Extract<Nodes, { type: "link" | "linkReference" }>,
    start: number,
    end: number,
  ) {
    const labelStart = node.children[0]?.position?.start.offset;
    const labelEnd = node.children.at(-1)?.position?.end.offset;
    if (labelStart === undefined || labelEnd === undefined) {
      edits.push({ start, end, text: "" });
      return;
    }
    edits.push({ start, end: labelStart, text: "" });
    edits.push({ start: labelEnd, end, text: "" });
  }
  // An external link to anything but an https URL loses its destination.
  function dropUnsafeDestination(node: Nodes, start: number, end: number) {
    if (node.type !== "link" && node.type !== "linkReference") return;
    const target = node.type === "link" ? node : definitions.get(node.identifier);
    if (pluginOverviewUrl(target?.url)) return;
    dropDestination(node, start, end);
  }
  function adaptTableHeaderGap(start: number, previous?: Nodes, line?: number) {
    if (previous?.type !== "paragraph" || previous.position?.end.line !== (line ?? -1) - 1) return;
    // MD4C only recognizes a table header on the first line of a paragraph.
    const lineStart =
      Math.max(source.lastIndexOf("\n", start - 1), source.lastIndexOf("\r", start - 1)) + 1;
    const newline = source.slice(lineStart - 2, lineStart).replace(/[^\r\n]/g, "");
    const blank = source.slice(lineStart, start).replace(/[^>]/g, " ").trimEnd();
    const boundary = lineStart - newline.length;
    edits.push({ start: boundary, end: lineStart, text: `${newline}${blank}${newline}` });
  }
  function adaptTableRow(start: number, end: number) {
    // MD4C's always-enabled spoiler extension otherwise consumes adjacent cell
    // delimiters. Spaces keep empty GFM cells empty without producing spoilers.
    const row = source.slice(start, end);
    for (const match of row.matchAll(/(?<!\\)\|(?=\|)/g)) {
      if (isOffsetInRanges(start + match.index, mathRanges)) continue;
      edits.push({ start: start + match.index + 1, end: start + match.index + 1, text: " " });
    }
  }
  // Entities and spoiler delimiters of source[start, end), as the text the library should read.
  function adaptPlainText(start: number, end: number): string {
    const slice = source.slice(start, end);
    return slice.replace(
      /(?<!\\)(?:(&(?:#(?:[xX][\da-fA-F]+|\d+)|[a-zA-Z][a-zA-Z\d]+);)|(\|\|))/g,
      (match, entity: string | undefined, _bars: string | undefined, offset: number) => {
        if (isOffsetInRanges(start + offset, mathRanges)) return match;
        if (entity) return decodeString(entity).replace(/[!-/:-@[-`{-~]/g, "\\$&");
        return "\\|\\|";
      },
    );
  }
  // One edit per text node: a short URL label and the entity and spoiler edits of the same node
  // would otherwise overlap, because the edits apply by original offsets.
  function adaptTextNode(start: number, end: number, insideLink: boolean, endsSpan: boolean) {
    let text = "";
    let cursor = start;
    for (const url of insideLink ? [] : findLabelledUrls(start, end, endsSpan)) {
      text += `${adaptPlainText(cursor, url.start)}[${escapeMarkdownText(url.label)}](<${url.url}>)`;
      cursor = url.end;
    }
    text += adaptPlainText(cursor, end);
    if (text !== source.slice(start, end)) edits.push({ start, end, text });
  }
  // An edit to a link, in the way the destinations mode asks for.
  function adaptLink(node: Nodes, start: number, end: number) {
    if (isOffsetInRanges(start, mathRanges)) return;
    // Math keeps its TeX, such as `[0,1](x)`; if MD4C reads a link there instead, the inert
    // link renderer shows only its text.
    if (inert) {
      if (node.type === "link" || node.type === "linkReference") dropDestination(node, start, end);
      return;
    }
    if (httpsOnly) {
      dropUnsafeDestination(node, start, end);
    } else if (node.type === "link") {
      const title = workspaceHoverTitle(node, source.slice(start, end), workspaceRoot);
      if (title !== null)
        edits.push({ start: end - 1, end: end - 1, text: ` ${JSON.stringify(title)}` });
    }
  }
  // The parser turns a raw media block (<video src>, <img src>) into a node that fetches its
  // source, so an inert text keeps no raw tag at all, apart from a line break.
  function dropRawHtml(start: number, end: number) {
    if (isOffsetInRanges(start, mathRanges)) return;
    if (!/^<br\s*\/?>$/i.test(source.slice(start, end))) edits.push({ start, end, text: "" });
  }
  function visit(node: Nodes, previous?: Nodes, insideLink = false, endsSpan = false) {
    const position = node.position;
    if (position?.start.offset !== undefined && position.end.offset !== undefined) {
      const start = position.start.offset;
      const end = position.end.offset;
      if (node.type === "paragraph") splitStandaloneImages(node, start, end);
      if (node.type === "table") adaptTableHeaderGap(start, previous, position.start.line);
      adaptLink(node, start, end);
      if (inert && node.type === "html") {
        dropRawHtml(start, end);
        return;
      }
      if (node.type === "tableRow") adaptTableRow(start, end);
      if (node.type === "image" || node.type === "imageReference") {
        if (inert || !isOffsetInRanges(start, mathRanges)) collectImage(node, start, end);
        return;
      }
      if (node.type === "text") adaptTextNode(start, end, insideLink, endsSpan);
    }
    if ("children" in node) {
      const withinLink = insideLink || node.type === "link" || node.type === "linkReference";
      const isSpan = node.type === "emphasis" || node.type === "strong";
      node.children.forEach((child, index) =>
        visit(
          child,
          node.children[index - 1],
          withinLink,
          isSpan && index === node.children.length - 1,
        ),
      );
    }
  }
  visit(getTree());
  return {
    images,
    ...metadata,
    render(
      urls: ReadonlyMap<string, string> = new Map(),
      unavailableImages: ReadonlySet<string> = new Set(),
      pendingImages: ReadonlySet<string> = new Set(),
    ) {
      const replacements = [...edits];
      for (const image of images) {
        const unavailable = unavailableImages.has(image.source);
        const pending = pendingImages.has(image.source);
        if (!unavailable && !pending && /^(https?:|data:|blob:)/i.test(image.source)) continue;
        let url = unavailable ? undefined : urls.get(image.source);
        if (pending && !unavailable) url = PENDING_MARKDOWN_IMAGE;
        replacements.push({
          start: image.start,
          end: image.end,
          text: url
            ? `![${image.alt.replace(/[[\]\\]/g, "\\$&")}](<${url}>${image.title ? ` ${JSON.stringify(image.title)}` : ""})`
            : escapeMarkdownText(image.alt),
        });
      }
      let result = source;
      for (const edit of replacements.sort((a, b) => b.start - a.start)) {
        result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
      }
      return result;
    },
  };
}

function escapeMarkdownText(text: string): string {
  return text.replace(/[!-/:-@[-`{-~]/g, "\\$&");
}
