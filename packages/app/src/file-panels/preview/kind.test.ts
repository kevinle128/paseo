import { describe, expect, it } from "vitest";
import {
  AUDIO_PREVIEW_EXTENSIONS,
  filePreviewKind,
  hostPreviewMimeTypeFromExtension,
  isWorkspaceFontPreviewPath,
  isWorkspaceImagePreviewPath,
  isWorkspacePreviewEntryPath,
  mediaKindFromPath,
  officePreviewKind,
  VIDEO_PREVIEW_EXTENSIONS,
} from "./kind";

// The daemon derives a file's MIME type from its extension, so this suite skips the cases where a
// MIME type contradicts the extension (a ".json" file reported as PDF) or stands alone with no
// name. Those exist in the source suite for HTTP attachments, which Paseo does not have.

const GENERIC_MIME_TYPES = [
  "",
  "application/octet-stream",
  "binary/octet-stream",
  "application/unknown",
  " APPLICATION/UNKNOWN ; charset=utf-8",
  "text/plain",
];

describe("workspace file previews", () => {
  it.each([
    ["zip", "archive", "application/zip"],
    ["sqlite", "sqlite", "application/vnd.sqlite3"],
  ])("recognizes binary preview %s", (extension, kind, mimeType) => {
    const name = `files#draft/sample.${extension.toUpperCase()}`;
    for (const genericMime of GENERIC_MIME_TYPES) {
      expect(filePreviewKind({ name, mimeType: genericMime })).toBe(kind);
    }
    expect(isWorkspacePreviewEntryPath(name)).toBe(true);
    expect(isWorkspacePreviewEntryPath(`${name}?download=1`)).toBe(false);
    expect(hostPreviewMimeTypeFromExtension(`.${extension}`)).toBe(mimeType);
  });

  it.each([
    ["tar", "archive"],
    ["tgz", "archive"],
    ["gz", "archive"],
    ["jar", "archive"],
    ["dmg", "archive"],
    ["sqlite3", "sqlite"],
  ])("recognizes .%s as %s", (extension, kind) => {
    expect(filePreviewKind({ name: `sample.${extension}` })).toBe(kind);
  });

  it("opens a .db file as SQLite only when the host reports the SQLite type", () => {
    expect(filePreviewKind({ name: "zone.db", mimeType: "text/plain" })).toBe("text");
    expect(filePreviewKind({ name: "cache.db", mimeType: "application/octet-stream" })).toBe(
      "unsupported",
    );
    expect(filePreviewKind({ name: "cache.db" })).toBe("unsupported");
    expect(filePreviewKind({ name: "app.db", mimeType: "application/vnd.sqlite3" })).toBe("sqlite");
    expect(filePreviewKind({ name: "app.db", mimeType: "application/x-sqlite3" })).toBe("sqlite");
    expect(isWorkspacePreviewEntryPath("app.db")).toBe(false);
    expect(hostPreviewMimeTypeFromExtension(".db")).toBeNull();
  });

  it("previews a TypeScript file the OS labels as MPEG transport stream as text", () => {
    expect(filePreviewKind({ name: "clamp.ts", mimeType: "video/mp2t" })).toBe("text");
  });

  it.each(["ttf", "otf", "woff", "woff2"])("previews %s fonts", (extension) => {
    expect(
      filePreviewKind({
        name: `sample.${extension}`,
        mimeType: "application/octet-stream",
      }),
    ).toBe("font");
    expect(isWorkspaceFontPreviewPath(`/tmp/sample.${extension.toUpperCase()}`)).toBe(true);
    expect(isWorkspacePreviewEntryPath(`sample.${extension}`)).toBe(true);
    expect(hostPreviewMimeTypeFromExtension(`.${extension}`)).toBe(`font/${extension}`);
    expect(isWorkspaceFontPreviewPath(`sample.${extension}?download=1`)).toBe(false);
    expect(filePreviewKind({ name: `sample.${extension}`, mimeType: "application/zip" })).toBe(
      "archive",
    );
  });

  it("classifies a font by its MIME type when the daemon reports one", () => {
    expect(filePreviewKind({ name: "download", mimeType: "font/ttf" })).toBe("font");
  });

  it.each([
    [
      "quarterly-report.DOCX",
      "docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
    [
      "finance#q4/operating-plan.xlsx",
      "xlsx",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ],
    [
      "deck.pptx",
      "pptx",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ],
  ])("recognizes Office assets at literal path %s", (name, kind, mimeType) => {
    expect(officePreviewKind({ name })).toBe(kind);
    for (const genericMime of GENERIC_MIME_TYPES) {
      expect(filePreviewKind({ name, mimeType: genericMime })).toBe(kind);
    }
    expect(isWorkspacePreviewEntryPath(name)).toBe(true);
    expect(hostPreviewMimeTypeFromExtension(`.${kind}`)).toBe(mimeType);
    expect(filePreviewKind({ name: "download", mimeType })).toBe(kind);
  });

  it.each(["odt", "ods", "odp", "rtf", "epub", "ipynb"])("recognizes .%s documents", (kind) => {
    expect(filePreviewKind({ name: `sample.${kind}` })).toBe(kind);
  });

  it("reads an OLE container behind an Office name as an encrypted Office file", () => {
    expect(
      filePreviewKind({
        name: "locked.docx",
        mimeType: "application/x-ole-storage",
      }),
    ).toBe("docx");
    expect(filePreviewKind({ name: "locked.xlsx", mimeType: "application/cdfv2" })).toBe("xlsx");
  });

  it("keeps rich documents out of a surface that cannot show them", () => {
    expect(filePreviewKind({ name: "a.docx" }, { richDocuments: false })).toBe("unsupported");
    expect(filePreviewKind({ name: "a.mmd" }, { richDocuments: false })).toBe("unsupported");
    expect(filePreviewKind({ name: "a.ttf" }, { richDocuments: false })).toBe("unsupported");
  });

  it.each(["photo.heic", "photo.jfif", "favicon.ico", "scan.tiff"])(
    "recognizes image preview path %s",
    (path) => {
      expect(isWorkspaceImagePreviewPath(path)).toBe(true);
      expect(isWorkspacePreviewEntryPath(path)).toBe(true);
      expect(filePreviewKind({ name: path })).toBe("image");
    },
  );

  it("serves a .jfif photo as JPEG", () => {
    expect(hostPreviewMimeTypeFromExtension(".JFIF")).toBe("image/jpeg");
  });

  it("serves audio and video in place from the host", () => {
    expect(hostPreviewMimeTypeFromExtension(".m4a")).toBe("audio/mp4");
    expect(hostPreviewMimeTypeFromExtension(".weba")).toBe("audio/webm");
    expect(hostPreviewMimeTypeFromExtension(".opus")).toBe("audio/ogg");
    expect(hostPreviewMimeTypeFromExtension(".aiff")).toBe("audio/aiff");
    expect(hostPreviewMimeTypeFromExtension(".oga")).toBe("audio/ogg");
    expect(hostPreviewMimeTypeFromExtension(".mp4")).toBe("video/mp4");
    expect(hostPreviewMimeTypeFromExtension(".txt")).toBeNull();
  });

  it("rejects extensions that name object properties", () => {
    expect(hostPreviewMimeTypeFromExtension(".constructor")).toBeNull();
    expect(hostPreviewMimeTypeFromExtension(".toString")).toBeNull();
    expect(hostPreviewMimeTypeFromExtension(".__proto__")).toBeNull();
  });
});

describe("media path parsing", () => {
  // The kind comes from the decoded pathname, ignoring query and hash.
  it.each([
    ["https://cdn.example/clip.webm?download=1#t=2", "video"],
    ["https://example.com/download?name=recording.mp4", null],
    ["/tmp/tone.MP3", "audio"],
    ["tone.webm", "video"],
    ["tone.weba", "audio"],
    ["photo%20one.jfif", "image"],
  ])("classifies the decoded pathname of %s", (source, kind) => {
    expect(mediaKindFromPath(source)).toBe(kind);
  });
});

describe("attachment preview classification", () => {
  it.each([
    ["example.json", "application/octet-stream", "text"],
    ["report.pdf", "application/pdf", "pdf"],
    ["page.HTML", "", "html"],
    ["diagram.mmd", "", "mermaid"],
    ["deploy.sh", "application/x-shellscript", "text"],
    ["setup.ps1", "application/x-powershell", "text"],
    ["Thread-0123456789abcdef.jsonl", "application/x-ndjson", "text"],
    ["build.bat", "application/x-bat", "text"],
    ["episode.srt", "application/x-subrip", "text"],
    ["episode.sami", "application/x-sami", "text"],
    ["app.coffee", "application/vnd.coffeescript", "text"],
    ["renovate.json5", "application/json5", "text"],
    ["renovate.json5", "application/octet-stream", "text"],
    ["schema.dtd", "application/xml-dtd", "text"],
    ["api.raml", "application/raml+yaml", "text"],
    ["install.cmd", "", "text"],
    [".gitignore", "application/octet-stream", "text"],
    [".dockerignore", "application/octet-stream", "text"],
    [".npmignore", "", "text"],
    [".npmrc", "", "text"],
    [".prettierrc", "application/octet-stream", "text"],
    ["Containerfile", "", "text"],
    ["Jenkinsfile", "application/octet-stream", "text"],
    ["Procfile", "", "text"],
    ["Vagrantfile", "application/octet-stream", "text"],
    ["App.tsx", "application/x-tiled-tsx", "text"],
    ["report.CSV", "application/vnd.ms-excel", "text"],
    ["report.xls", "application/vnd.ms-excel", "unsupported"],
    ["image.bmp", "application/octet-stream", "image"],
    ["recording.mp3", "", "audio"],
    ["recording.opus", "audio/ogg", "audio"],
    ["clip.mov", "video/quicktime", "video"],
    ["clip.mov", "", "video"],
    ["archive.zip", "application/zip", "archive"],
  ])("classifies %s (%s) as %s", (name, mimeType, expected) => {
    expect(filePreviewKind({ name, mimeType })).toBe(expected);
  });

  it("keeps a daemon-reported image MIME type authoritative over the name", () => {
    expect(filePreviewKind({ name: "download", mimeType: "image/heic" })).toBe("image");
  });
});

describe("AUDIO_PREVIEW_EXTENSIONS", () => {
  it("lists the audio extensions without the dot, in table order", () => {
    expect(AUDIO_PREVIEW_EXTENSIONS).toEqual([
      "mp3",
      "wav",
      "ogg",
      "oga",
      "flac",
      "aac",
      "m4a",
      "opus",
      "aiff",
      "weba",
    ]);
  });
});

describe("VIDEO_PREVIEW_EXTENSIONS", () => {
  const hostMimeTypes = [
    ["avi", "video/x-msvideo"],
    ["m4v", "video/mp4"],
    ["mkv", "video/x-matroska"],
    ["mov", "video/quicktime"],
    ["mp4", "video/mp4"],
    ["ogv", "video/ogg"],
    ["webm", "video/webm"],
  ] as const;

  it("lists the video extensions without the dot, in table order", () => {
    expect(VIDEO_PREVIEW_EXTENSIONS).toEqual(["avi", "m4v", "mkv", "mov", "mp4", "ogv", "webm"]);
  });

  it.each(hostMimeTypes)(
    "recognizes .%s as video with the host MIME type %s",
    (extension, mime) => {
      expect(filePreviewKind({ name: `sample.${extension}` })).toBe("video");
      expect(hostPreviewMimeTypeFromExtension(`.${extension}`)).toBe(mime);
    },
  );

  it("recognizes a saved video with a generic picker MIME type", () => {
    expect(filePreviewKind({ name: "Recording.MOV", mimeType: "application/octet-stream" })).toBe(
      "video",
    );
    expect(hostPreviewMimeTypeFromExtension(".MOV")).toBe("video/quicktime");
  });

  it("does not treat a TypeScript file with a transport-stream MIME type as video", () => {
    expect(filePreviewKind({ name: "clamp.ts", mimeType: "video/vnd.dlna.mpeg-tts" })).toBe("text");
  });
});
