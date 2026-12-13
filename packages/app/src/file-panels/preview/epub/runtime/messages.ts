import { isPreviewFailureCode, type PreviewFailure } from "../../preview-failure";
import type { EpubBook, EpubLocation } from "../epub-protocol";
import type { EpubSurfaceLabels, EpubSurfacePalette } from "../surface/surface-types";

/** React Native → runtime. */
export type EpubRuntimeCommand =
  | { type: "init"; labels: EpubSurfaceLabels; palette: EpubSurfacePalette }
  | { type: "begin"; size: number }
  // base64, EPUB_RUNTIME_CHUNK_BYTES of file bytes
  | { type: "chunk"; seq: number; data: string }
  | { type: "open" }
  | { type: "unlock"; password: string }
  | { type: "show"; location: EpubLocation; zoom: number; title?: string };

/**
 * Runtime → React Native. Events cross a JSON bridge, and `JSON.stringify` drops a property whose
 * value is undefined, so `title` and `failure` may be absent.
 */
export type EpubRuntimeEvent =
  | { type: "ready" }
  | { type: "chunk-ack"; seq: number }
  | { type: "book"; book: EpubBook }
  | {
      type: "page";
      index: number;
      title?: string | undefined;
      failure?: PreviewFailure | undefined;
    }
  | { type: "password"; incorrect: boolean }
  | ({ type: "error" } & PreviewFailure)
  | { type: "navigate"; location: EpubLocation }
  | { type: "external"; url: string };

export const EPUB_RUNTIME_CHUNK_BYTES = 512 * 1024;
export const EPUB_RUNTIME_BASE_URL = "https://epub.invalid/";

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null;
const isString = (value: unknown): value is string => typeof value === "string";
const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const isOptional = (value: unknown, test: (value: unknown) => boolean) =>
  value === undefined || test(value);

function isLocation(value: unknown): value is EpubLocation {
  return isObject(value) && isNumber(value.index) && isOptional(value.anchor, isString);
}

function isFailure(value: unknown): value is PreviewFailure {
  return (
    isObject(value) &&
    isString(value.message) &&
    isOptional(value.code, isPreviewFailureCode) &&
    isOptional(value.sizeBytes, isNumber)
  );
}

function isBook(value: unknown): value is EpubBook {
  return (
    isObject(value) &&
    isNumber(value.first) &&
    typeof value.rtl === "boolean" &&
    Array.isArray(value.chapters) &&
    value.chapters.every(
      (chapter) =>
        isObject(chapter) &&
        isOptional(chapter.title, isString) &&
        typeof chapter.linear === "boolean",
    ) &&
    Array.isArray(value.contents) &&
    value.contents.every((item) => isLocation(item) && isString((item as unknown as Fields).title))
  );
}

const LABEL_KEYS = [
  "readAloud",
  "pauseNarration",
  "narrationFailed",
  "audioPreview",
  "videoPreview",
  "closeMedia",
] as const;
const PALETTE_KEYS = ["foreground", "muted", "border", "background"] as const;

function isLabels(value: unknown): value is EpubSurfaceLabels {
  return isObject(value) && LABEL_KEYS.every((key) => isString(value[key]));
}

function isPalette(value: unknown): value is EpubSurfacePalette {
  return (
    isObject(value) &&
    typeof value.dark === "boolean" &&
    PALETTE_KEYS.every((key) => isString(value[key]))
  );
}

function parsePage(value: Fields): EpubRuntimeEvent | null {
  if (
    !isNumber(value.index) ||
    !isOptional(value.title, isString) ||
    !isOptional(value.failure, isFailure)
  ) {
    return null;
  }
  return {
    type: "page",
    index: value.index,
    ...(value.title === undefined ? {} : { title: value.title as string }),
    ...(value.failure === undefined ? {} : { failure: value.failure as PreviewFailure }),
  };
}

function parseError(value: Fields): EpubRuntimeEvent | null {
  if (!isFailure(value)) return null;
  return {
    type: "error",
    message: value.message,
    ...(value.code === undefined ? {} : { code: value.code }),
    ...(value.sizeBytes === undefined ? {} : { sizeBytes: value.sizeBytes }),
  };
}

/** Reads a value the runtime posted; anything that is not a known event gives null. */
export function parseEpubRuntimeEvent(value: unknown): EpubRuntimeEvent | null {
  if (!isObject(value)) return null;
  switch (value.type) {
    case "ready":
      return { type: "ready" };
    case "chunk-ack":
      return isNumber(value.seq) ? { type: "chunk-ack", seq: value.seq } : null;
    case "book":
      return isBook(value.book) ? { type: "book", book: value.book } : null;
    case "page":
      return parsePage(value);
    case "password":
      return typeof value.incorrect === "boolean"
        ? { type: "password", incorrect: value.incorrect }
        : null;
    case "error":
      return parseError(value);
    case "navigate":
      return isLocation(value.location) ? { type: "navigate", location: value.location } : null;
    case "external":
      return isString(value.url) ? { type: "external", url: value.url } : null;
    default:
      return null;
  }
}

/** Reads a command sent to the runtime; anything that is not a known command gives null. */
export function parseEpubRuntimeCommand(value: unknown): EpubRuntimeCommand | null {
  if (!isObject(value)) return null;
  switch (value.type) {
    case "init":
      return isLabels(value.labels) && isPalette(value.palette)
        ? { type: "init", labels: value.labels, palette: value.palette }
        : null;
    case "begin":
      return isNumber(value.size) && value.size >= 0 ? { type: "begin", size: value.size } : null;
    case "chunk":
      return isNumber(value.seq) && isString(value.data)
        ? { type: "chunk", seq: value.seq, data: value.data }
        : null;
    case "open":
      return { type: "open" };
    case "unlock":
      return isString(value.password) ? { type: "unlock", password: value.password } : null;
    case "show":
      return isLocation(value.location) && isNumber(value.zoom) && isOptional(value.title, isString)
        ? {
            type: "show",
            location: value.location,
            zoom: value.zoom,
            ...(value.title === undefined ? {} : { title: value.title as string }),
          }
        : null;
    default:
      return null;
  }
}
