// Classification of a file into the kind of preview that opens it, and the MIME tables behind it.
// Ported from t3code (MIT, https://github.com/pingdotgg/t3code, packages/shared/src/filePreview.ts
// and mediaPreview.ts; see LICENSE.t3code). Paseo's daemon derives a file's MIME type from its extension, so the MIME
// argument here is either that value or empty; it never carries an independent opinion about the
// bytes, and the cases t3code needs for an HTTP attachment with a misleading MIME type do not apply.

export type FilePreviewKind =
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "html"
  | "markdown"
  | "mermaid"
  | "font"
  | "archive"
  | "sqlite"
  | "docx"
  | "xlsx"
  | "pptx"
  | "odt"
  | "ods"
  | "odp"
  | "rtf"
  | "epub"
  | "ipynb"
  | "text"
  | "unsupported";

export interface PreviewFileRef {
  readonly name: string;
  readonly mimeType?: string;
}

/** MIME types that say "unknown": the file extension decides instead. */
export const GENERIC_MIME_TYPES: ReadonlySet<string> = new Set([
  "application/octet-stream",
  "binary/octet-stream",
  "application/unknown",
  // macOS and Windows label TypeScript `.ts` files as MPEG transport streams, which no viewer plays.
  "video/mp2t",
  "video/vnd.dlna.mpeg-tts",
]);

const IMAGE_MIME_TYPE_BY_EXTENSION: ReadonlyMap<string, string> = new Map([
  [".avif", "image/avif"],
  [".bmp", "image/bmp"],
  [".heic", "image/heic"],
  [".heif", "image/heif"],
  [".gif", "image/gif"],
  [".ico", "image/x-icon"],
  // Chrome on Windows saves JPEGs from the web as .jfif.
  [".jfif", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".tif", "image/tiff"],
  [".tiff", "image/tiff"],
  [".webp", "image/webp"],
]);

const VIDEO_MIME_TYPE_BY_EXTENSION: ReadonlyMap<string, string> = new Map([
  ["avi", "video/x-msvideo"],
  ["m4v", "video/mp4"],
  ["mkv", "video/x-matroska"],
  ["mov", "video/quicktime"],
  ["mp4", "video/mp4"],
  ["ogv", "video/ogg"],
  ["webm", "video/webm"],
]);

/** Lower-case video extensions without the dot, in table order. */
export const VIDEO_PREVIEW_EXTENSIONS: readonly string[] = [...VIDEO_MIME_TYPE_BY_EXTENSION.keys()];

const AUDIO_MIME_TYPE_BY_EXTENSION: ReadonlyMap<string, string> = new Map([
  [".mp3", "audio/mpeg"],
  [".wav", "audio/wav"],
  [".ogg", "audio/ogg"],
  [".oga", "audio/ogg"],
  [".flac", "audio/flac"],
  [".aac", "audio/aac"],
  [".m4a", "audio/mp4"],
  [".opus", "audio/ogg"],
  [".aiff", "audio/aiff"],
  [".weba", "audio/webm"],
]);

/** Lower-case audio extensions without the dot, in table order. */
export const AUDIO_PREVIEW_EXTENSIONS: readonly string[] = [
  ...AUDIO_MIME_TYPE_BY_EXTENSION.keys(),
].map((extension) => extension.slice(1));

const BROWSER_MIME_TYPE_BY_EXTENSION: ReadonlyMap<string, string> = new Map([
  [".htm", "text/html"],
  [".html", "text/html"],
  [".pdf", "application/pdf"],
]);

const FONT_MIME_TYPE_BY_EXTENSION: ReadonlyMap<string, string> = new Map([
  [".ttf", "font/ttf"],
  [".otf", "font/otf"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
]);

const BINARY_MIME_TYPE_BY_EXTENSION: ReadonlyMap<string, string> = new Map([
  [".zip", "application/zip"],
  [".jar", "application/java-archive"],
  [".tar", "application/x-tar"],
  [".gz", "application/gzip"],
  [".tgz", "application/gzip"],
  [".dmg", "application/x-apple-diskimage"],
  [".sqlite", "application/vnd.sqlite3"],
  [".sqlite3", "application/vnd.sqlite3"],
  [".db", "application/vnd.sqlite3"],
]);

/** Binary-preview extensions that text formats use too, so text/plain is a real answer for them. */
const TEXT_SHARED_EXTENSIONS: ReadonlySet<string> = new Set([".db"]);

const OFFICE_MIME_TYPES = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  rtf: "application/rtf",
  epub: "application/epub+zip",
  ipynb: "application/x-ipynb+json",
} as const;

export type OfficePreviewKind = keyof typeof OFFICE_MIME_TYPES;

const OFFICE_KINDS = Object.keys(OFFICE_MIME_TYPES) as OfficePreviewKind[];

const SOURCE_EXTENSIONS =
  /^\.(txt|log|json|jsonc|json5|jsonl|ndjson|yaml|yml|toml|ini|conf|config|env|csv|tsv|xml|css|scss|sass|less|js|jsx|mjs|cjs|ts|tsx|mts|cts|py|pyi|rb|go|rs|swift|kt|kts|java|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|fish|sql|graphql|gql|vue|svelte|r|lua|ex|exs|erl|hs|clj|dart|diff|patch|lock|properties|gradle|ps1|bat|cmd)$/;

const SOURCE_FILE_NAMES =
  /^(dockerfile|containerfile|jenkinsfile|procfile|vagrantfile|brewfile|justfile|makefile|gemfile|rakefile|license|readme|\.[a-z]*ignore|\.[a-z]+rc|\.gitattributes|\.editorconfig|\.env)(\.|$)/i;

const TEXT_APPLICATION_MIME_TYPES =
  /^(application\/(json|json5|.*\+json|x-ndjson|xml|xml-dtd|.*\+xml|javascript|x-javascript|yaml|.*\+yaml|x-yaml|toml|sql|typescript|x-shellscript|x-ruby|x-php|x-perl|x-awk|x-csh|x-fishscript|x-powershell|x-bat|x-subrip|x-sami|vnd\.coffeescript|vnd\.dart))$/;

function normalizedMime(file: PreviewFileRef): string {
  return file.mimeType?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

function extensionOf(name: string): string {
  return name.slice(name.lastIndexOf(".")).toLowerCase();
}

function isGenericMime(mime: string): boolean {
  return mime === "" || GENERIC_MIME_TYPES.has(mime) || mime === "text/plain";
}

function videoMimeType(file: PreviewFileRef): string | null {
  const mime = normalizedMime(file);
  if (mime.startsWith("video/") && !GENERIC_MIME_TYPES.has(mime)) return mime;
  if (mime !== "" && !GENERIC_MIME_TYPES.has(mime)) return null;
  const dot = file.name.lastIndexOf(".");
  if (dot < 0) return null;
  return VIDEO_MIME_TYPE_BY_EXTENSION.get(file.name.slice(dot + 1).toLowerCase()) ?? null;
}

export function isWorkspaceFontPreviewPath(path: string): boolean {
  return /\.(ttf|otf|woff2?)$/i.test(path);
}

export function isWorkspaceImagePreviewPath(path: string): boolean {
  const literalPath = path.toLowerCase();
  for (const extension of IMAGE_MIME_TYPE_BY_EXTENSION.keys()) {
    if (literalPath.endsWith(extension)) return true;
  }
  return false;
}

export function audioMimeTypeFromExtension(extension: string): string | null {
  if (!/^\.[a-z0-9-]+$/i.test(extension)) return null;
  return AUDIO_MIME_TYPE_BY_EXTENSION.get(extension.toLowerCase()) ?? null;
}

/** Classifies a literal filesystem extension, without URL decoding or suffix removal. */
export function mediaMimeTypeFromExtension(extension: string): string | null {
  if (!/^\.[a-z0-9]+$/i.test(extension)) return null;
  return (
    IMAGE_MIME_TYPE_BY_EXTENSION.get(extension.toLowerCase()) ??
    videoMimeType({ name: `media${extension}` })
  );
}

/** Classifies an authored media path or URL. Filesystem validation uses the literal extension. */
function mediaMimeType(path: string): string | null {
  const trimmed = path.trim();
  const source = trimmed.startsWith("<") && trimmed.endsWith(">") ? trimmed.slice(1, -1) : trimmed;
  const dataMimeType = /^data:((?:image|video|audio)\/[\w.+-]+)[;,]/i.exec(source)?.[1];
  if (dataMimeType) return dataMimeType.toLowerCase();

  let sourcePath = source.split(/[?#]/, 1)[0] ?? "";
  if (/^(?:https?:|file:|\/\/)/i.test(source)) {
    try {
      sourcePath = new URL(source, "https://media.invalid").pathname;
    } catch {
      return null;
    }
  }
  try {
    sourcePath = decodeURIComponent(sourcePath);
  } catch {
    // A path with a stray percent sign is already literal.
  }
  const basename = sourcePath.split(/[\\/]/).at(-1) ?? "";
  const extensionIndex = basename.lastIndexOf(".");
  if (extensionIndex < 0) return null;
  const extension = basename.slice(extensionIndex);
  return mediaMimeTypeFromExtension(extension) ?? audioMimeTypeFromExtension(extension);
}

export function mediaKindFromPath(path: string): "image" | "video" | "audio" | null {
  const mimeType = mediaMimeType(path);
  if (mimeType === null) return null;
  if (mimeType.startsWith("audio/")) return "audio";
  return mimeType.startsWith("video/") ? "video" : "image";
}

export function officePreviewKind(file: PreviewFileRef): OfficePreviewKind | null {
  const mime = normalizedMime(file);
  if (mime === "text/rtf") return "rtf";
  const name = file.name.toLowerCase();
  for (const kind of OFFICE_KINDS) {
    if (mime === OFFICE_MIME_TYPES[kind]) return kind;
    const ooxml = kind === "docx" || kind === "xlsx" || kind === "pptx";
    const encryptedContainer = mime === "application/x-ole-storage" || mime === "application/cdfv2";
    if (
      (isGenericMime(mime) ||
        (ooxml && encryptedContainer) ||
        (kind === "ipynb" && mime === "application/json")) &&
      name.endsWith(`.${kind}`)
    ) {
      return kind;
    }
  }
  return null;
}

export function binaryPreviewKind(file: PreviewFileRef): "archive" | "sqlite" | null {
  const mime = normalizedMime(file);
  if (["application/vnd.sqlite3", "application/x-sqlite3", "application/x-sqlite"].includes(mime)) {
    return "sqlite";
  }
  if (
    [
      "application/zip",
      "application/x-zip-compressed",
      "application/java-archive",
      "application/x-java-archive",
      "application/x-tar",
      "application/gzip",
      "application/x-gzip",
      "application/x-compressed-tar",
      "application/x-apple-diskimage",
    ].includes(mime)
  ) {
    return "archive";
  }
  if (!isGenericMime(mime)) return null;
  const extension = extensionOf(file.name);
  // The daemon reports a .db file whose bytes are text (a DNS zone file) as text/plain.
  if (mime === "text/plain" && TEXT_SHARED_EXTENSIONS.has(extension)) return null;
  const inferred = BINARY_MIME_TYPE_BY_EXTENSION.get(extension);
  if (!inferred) return null;
  return inferred === "application/vnd.sqlite3" ? "sqlite" : "archive";
}

/** The kind a file's extension names, for a file whose MIME type says nothing. */
function kindFromExtension(
  name: string,
  extension: string,
  richDocuments: boolean,
): FilePreviewKind | null {
  if (extension === ".pdf") return "pdf";
  if (/^\.html?$/.test(extension)) return "html";
  if (/^\.(md|markdown|mdown|mkd|mdx)$/.test(extension)) return "markdown";
  if (richDocuments && /^\.(mmd|mermaid)$/.test(extension)) return "mermaid";
  if (richDocuments && isWorkspaceFontPreviewPath(name)) return "font";
  if (richDocuments && extension === ".rtf") return "text";
  const media = mediaMimeTypeFromExtension(extension);
  if (media?.startsWith("image/")) return "image";
  if (media?.startsWith("video/")) return "video";
  if (audioMimeTypeFromExtension(extension) !== null) return "audio";
  if (
    SOURCE_EXTENSIONS.test(extension) ||
    SOURCE_FILE_NAMES.test(name.split(/[\\/]/).at(-1) ?? "")
  ) {
    return "text";
  }
  return null;
}

const KIND_BY_EXACT_MIME: ReadonlyMap<string, FilePreviewKind> = new Map([
  ["application/pdf", "pdf"],
  ["text/html", "html"],
  ["text/markdown", "markdown"],
  ["text/x-markdown", "markdown"],
]);

/** Kinds for files that an operating system's MIME database labels with another format's type. */
function kindFromMislabelledMime(
  mime: string,
  extension: string,
  richDocuments: boolean,
): FilePreviewKind | null {
  // Linux's MIME database assigns .mdx to Sega 32X ROMs; text decoding still rejects binary bytes.
  if (extension === ".mdx" && mime === "application/x-genesis-32x-rom") return "markdown";
  // Linux's MIME database also assigns .otf to OpenDocument formula templates.
  // FontFace validates the actual bytes before a specimen is shown.
  if (
    richDocuments &&
    extension === ".otf" &&
    mime === "application/vnd.oasis.opendocument.formula-template"
  ) {
    return "font";
  }
  if (extension === ".tsx" && mime === "application/x-tiled-tsx") return "text";
  // Windows labels .csv files as Excel sheets when Excel is installed.
  if (extension === ".csv" && mime === "application/vnd.ms-excel") return "text";
  return null;
}

export function filePreviewKind(
  file: PreviewFileRef,
  options?: { readonly richDocuments?: boolean },
): FilePreviewKind {
  const mime = normalizedMime(file);
  const name = file.name.toLowerCase();
  const extension = extensionOf(name);
  const generic = isGenericMime(mime);
  const richDocuments = options?.richDocuments !== false;
  const office = richDocuments ? officePreviewKind(file) : null;
  if (office) return office;
  const binary = binaryPreviewKind(file);
  if (binary) return binary;
  const exact = KIND_BY_EXACT_MIME.get(mime);
  if (exact) return exact;
  const quirk = kindFromMislabelledMime(mime, extension, richDocuments);
  if (quirk) return quirk;
  if (richDocuments && mime === "text/vnd.mermaid") return "mermaid";
  if (richDocuments && mime.startsWith("font/")) return "font";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/") && !generic) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (generic) {
    const fromExtension = kindFromExtension(name, extension, richDocuments);
    if (fromExtension) return fromExtension;
  }
  if (mime.startsWith("text/") || TEXT_APPLICATION_MIME_TYPES.test(mime)) return "text";
  return "unsupported";
}

/**
 * The MIME type a host serves for a file extension, or null when the extension is not a preview
 * format. It follows the daemon's own table, so a client can predict what a read will report.
 */
export function hostPreviewMimeTypeFromExtension(extension: string): string | null {
  if (!/^\.[a-z0-9-]+$/i.test(extension)) return null;
  const lower = extension.toLowerCase();
  const officeKind = lower.slice(1);
  const office = Object.hasOwn(OFFICE_MIME_TYPES, officeKind)
    ? OFFICE_MIME_TYPES[officeKind as OfficePreviewKind]
    : null;
  return (
    mediaMimeTypeFromExtension(extension) ??
    audioMimeTypeFromExtension(extension) ??
    BROWSER_MIME_TYPE_BY_EXTENSION.get(lower) ??
    FONT_MIME_TYPE_BY_EXTENSION.get(lower) ??
    BINARY_MIME_TYPE_BY_EXTENSION.get(lower) ??
    office
  );
}

/** Whether a literal path opens in a dedicated preview rather than as text. */
export function isWorkspacePreviewEntryPath(path: string): boolean {
  const literalPath = path.toLowerCase();
  return (
    literalPath.endsWith(".htm") ||
    literalPath.endsWith(".html") ||
    literalPath.endsWith(".pdf") ||
    isWorkspaceImagePreviewPath(path) ||
    isWorkspaceFontPreviewPath(path) ||
    officePreviewKind({ name: path }) !== null ||
    binaryPreviewKind({ name: path }) !== null
  );
}
