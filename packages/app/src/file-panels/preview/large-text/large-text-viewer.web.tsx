// Ported from t3code (MIT), apps/web/src/components/files/LargeTextViewer.tsx @ 5769aab5. See ../LICENSE.t3code
import { useCallback, useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { PluginFile } from "@getpaseo/plugin/client";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useOptionalToast } from "@/contexts/toast-api-context";
import { previewEngineUrl } from "@/file-preview/engines/engine-url";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import type { Theme } from "@/styles/theme";
import { formatFileSize } from "@/utils/format-file-size";
import { FilePanelLoading } from "../../loading";
import { parseDelimitedPreview, type PreviewDelimiter } from "../delimited/delimited";
import { engineFailure } from "../engine-failure";
import { LARGE_TEXT_MAX_BYTES } from "../limits";
import { PreviewFailureView, PreviewNotice } from "../preview-chrome";
import { PreviewError, previewFailure, type PreviewFailure } from "../preview-failure";
import { startWorker } from "../start-worker.web";
import { decodeFileText } from "../text-decode";
import { WorkerClosedError } from "../worker-rpc";
import {
  LARGE_TEXT_MAX_COLUMNS,
  PREVIEW_PAGE_ROWS,
  type TextPreviewRequest,
  type TextPreviewResult,
} from "./protocol";
import { openRangeFeed, type RangeFeed } from "./range-feed";
import { ThemedVirtualTable } from "./virtual-table.web";

const FIRST_SCREEN_BYTES = 16 * 1024;
const MAX_CACHED_PAGES = 12;

const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const foregroundMutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function firstScreen(text: string, delimiter: PreviewDelimiter | null, complete: boolean) {
  if (!text || text.includes("\0")) return [];
  const rows = delimiter
    ? parseDelimitedPreview(text, delimiter, {
        maxRows: PREVIEW_PAGE_ROWS * 2 + 1,
        maxColumns: LARGE_TEXT_MAX_COLUMNS + 1,
        maxCellLength: FIRST_SCREEN_BYTES,
        inputComplete: complete,
      }).rows
    : text
        .replace(/\r?\n$|\r$/, "")
        .split(/\r\n|\n|\r/)
        .slice(0, PREVIEW_PAGE_ROWS * 2 + 1)
        .map((line) => [line]);
  // A byte range can end inside a line; the table parser already drops a cut record.
  if (!complete && !delimiter) rows.pop();
  return rows.slice(0, PREVIEW_PAGE_ROWS * 2);
}

type Meta = Extract<TextPreviewResult, { type: "meta" }>;
type PageMap = Map<number, string[][]>;

function firstScreenState(text: string, delimiter: PreviewDelimiter | null, complete: boolean) {
  const rows = firstScreen(text, delimiter, complete);
  if (!rows.length) return null;
  const widest = rows.reduce((max, row) => Math.max(max, row.length), 1);
  return {
    pages: new Map(
      [0, PREVIEW_PAGE_ROWS]
        .filter((start) => start < rows.length)
        .map((start) => [start / PREVIEW_PAGE_ROWS, rows.slice(start, start + PREVIEW_PAGE_ROWS)]),
    ),
    meta: {
      type: "meta",
      count: rows.length,
      columns: Math.min(LARGE_TEXT_MAX_COLUMNS, widest),
      columnsTruncated: widest > LARGE_TEXT_MAX_COLUMNS,
      complete: false,
    } satisfies Meta as Meta,
  };
}

function sameRows(left: readonly string[][], right: readonly string[][]): boolean {
  return (
    left.length === right.length &&
    left.every((row, index) => {
      const other = right[index]!;
      return row.length === other.length && row.every((cell, column) => cell === other[column]);
    })
  );
}

/** Stores a page, keeping the first one and at most MAX_CACHED_PAGES; an unchanged page keeps the map. */
function withPage(old: PageMap, index: number, rows: string[][]): PageMap {
  const previous = old.get(index);
  if (previous && sameRows(previous, rows)) return old;
  const next = new Map(old);
  next.delete(index);
  next.set(index, rows);
  if (next.size > MAX_CACHED_PAGES) next.delete([...next.keys()].find((key) => key !== 0)!);
  return next;
}

/** A file that changes during a load restarts it this many times before the load fails. */
const MAX_RESTARTS = 2;

// Reopening a recent file paints its first screen at once while the worker indexes it again.
const recentFirstScreens = new Map<string, { text: string; complete: boolean }>();

function rememberFirstScreen(key: string, text: string, complete: boolean) {
  recentFirstScreens.delete(key);
  recentFirstScreens.set(key, { text, complete });
  if (recentFirstScreens.size > 32) {
    const oldest = recentFirstScreens.keys().next();
    if (!oldest.done) recentFirstScreens.delete(oldest.value);
  }
}

/** The bytes as a buffer the worker can take over, copying when the view shares its buffer. */
function toTransferable(bytes: Uint8Array): ArrayBuffer {
  const { buffer } = bytes;
  if (
    buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === buffer.byteLength
  ) {
    return buffer;
  }
  return bytes.slice().buffer;
}

function isFileChangedError(cause: unknown): boolean {
  return cause instanceof Error && cause.name === "PluginFileConflictError";
}

/**
 * Starts the indexing worker once the engine host is loaded. The worker ends with the signal.
 * A host that cannot load, or a worker script that cannot load, is an `engineUnreadable` failure.
 */
async function startIndexWorker(input: {
  open: Extract<TextPreviewRequest, { type: "open" }>;
  attempt: number;
  signal: AbortSignal;
  onStarted: (engine: Worker | null) => void;
  onResult: (result: TextPreviewResult, engine: Worker) => void;
  onFailure: (failure: PreviewFailure) => void;
}): Promise<void> {
  const { signal } = input;
  let engines;
  try {
    engines = await ensurePreviewEngines();
  } catch (cause) {
    if (!signal.aborted) input.onFailure(engineFailure(cause));
    return;
  }
  if (signal.aborted) return;
  let engine: Worker;
  try {
    engine = startWorker(previewEngineUrl(engines.urls.largeTextWorker, input.attempt));
  } catch (cause) {
    input.onFailure(engineFailure(cause));
    return;
  }
  input.onStarted(engine);
  signal.addEventListener(
    "abort",
    () => {
      engine.terminate();
      input.onStarted(null);
    },
    { once: true },
  );
  engine.addEventListener("message", (event: MessageEvent<TextPreviewResult>) => {
    if (!signal.aborted) input.onResult(event.data, engine);
  });
  engine.addEventListener("error", (event) => {
    // The failure is shown with Try again; it must not also surface as an uncaught window error.
    event.preventDefault();
    if (!signal.aborted) {
      input.onFailure(
        engineFailure(new WorkerClosedError(event.message || "The preview worker failed")),
      );
    }
  });
  // A Worker has no target origin.
  // oxlint-disable-next-line unicorn/require-post-message-target-origin
  engine.postMessage(input.open);
}

/** Counts appear once indexing ends; the prefix count alone would understate the file. */
function statusText(t: TFunction, locale: string, meta: Meta, delimiter: PreviewDelimiter | null) {
  if (!meta.complete) return "";
  const format = new Intl.NumberFormat(locale);
  const count = (key: string, value: number) =>
    t(`panels.file.preview.table.${key}`, { count: value, formatted: format.format(value) });
  const rowCount = Math.max(0, meta.count - 1);
  const columnCount = meta.count ? meta.columns : 0;
  const counts = delimiter
    ? `${count("rows", rowCount)} · ${count("columns", columnCount)}`
    : count("lines", meta.count);
  if (meta.sizeBytes === undefined) return counts;
  const size =
    meta.sizeBytes === 0
      ? t("panels.file.preview.table.zeroBytes")
      : formatFileSize(meta.sizeBytes);
  return `${counts} · ${size}`;
}

export interface LargeTextViewerProps {
  readonly name: string;
  /** The whole text, already in the window. Set this or `source`. */
  readonly text?: string;
  /** A file read by range and streamed to the worker. Set this or `text`. */
  readonly source?: { readonly file: PluginFile; readonly sizeBytes: number };
  readonly delimiter: PreviewDelimiter | null;
  /** Try again count: each attempt starts the worker from a fresh URL. */
  readonly attempt: number;
  readonly onRetry: () => void;
  /** Extra actions beside Try again on the failure view, such as Download. */
  readonly failureActions?: ReactNode;
  /** The user chose to read a file past the size cap. */
  readonly allowLargeFile?: boolean;
  /** Shown on a "too large" failure while `allowLargeFile` is false. */
  readonly onLoadAnyway?: () => void;
  /** Called when a load starts; the load reads the newest version on disk. */
  readonly onLoadStart?: () => void;
  /**
   * Called once when a load ends: `true` when indexing completed, `false` when it failed. The
   * owner applies a pending disk change after a success and reloads nothing after a failure.
   * `tooLarge` marks a failure that refused the file for its size.
   */
  readonly onSettled?: (ok: boolean, tooLarge?: boolean) => void;
  readonly revealLine?: number | null;
  readonly revealRequestId?: number;
}

export function LargeTextViewer(props: LargeTextViewerProps) {
  const { t, i18n } = useTranslation();
  const toast = useOptionalToast();
  const { text, delimiter, attempt, allowLargeFile = false } = props;
  const [meta, setMeta] = useState<Meta | null>(null);
  const [pages, setPages] = useState<PageMap>(() => new Map());
  const [error, setError] = useState<PreviewFailure | null>(null);
  // Loads that restarted because the file changed while it was read, per attempt.
  const [restarts, setRestarts] = useState({ attempt, count: 0 });
  const restartCount = restarts.attempt === attempt ? restarts.count : 0;
  const worker = useRef<Worker | null>(null);
  const workerReady = useRef(false);
  const pending = useRef(new Set<number>());
  const clipboardSession = useRef<{ writing: boolean; staged?: string }>({ writing: false });
  const copyPending = useRef<{
    waitingForIndex: boolean;
    resolve: (text: string) => void;
    reject: (cause: Error) => void;
  } | null>(null);
  const announceLoadStart = useEffectEvent(() => props.onLoadStart?.());
  const announceSettled = useEffectEvent((ok: boolean, tooLarge: boolean) =>
    props.onSettled?.(ok, tooLarge),
  );
  const sourceFile = props.source?.file;
  const sourceSize = props.source?.sizeBytes;
  // Own the range feed and indexing worker, discarding their replies when the input changes or the
  // viewer unmounts.
  useEffect(() => {
    // A replacement input must discard the previous worker's error and pages.
    // oxlint-disable-next-line react/set-state-in-effect
    setError(null);
    setMeta(null);
    setPages(new Map());
    const requested = pending.current;
    const controller = new AbortController();
    const { signal } = controller;
    let indexed = false;
    let prefetched = false;
    let settled = false;
    let feeding = true;
    let rangeFeed: RangeFeed | null = null;
    let firstSent = false;
    const settle = (ok: boolean, tooLarge = false) => {
      if (settled || signal.aborted) return;
      settled = true;
      announceSettled(ok, tooLarge);
    };
    const fail = (failure: PreviewFailure) => {
      if (signal.aborted) return;
      feeding = false;
      settle(false, failure.code === "documentTooLarge");
      // A copy waiting for the index would never get it.
      copyPending.current?.reject(new Error(failure.message));
      copyPending.current = null;
      // The indexed bytes are of no use once the load failed.
      worker.current?.terminate();
      worker.current = null;
      setError(failure);
    };
    const failRead = (cause: unknown) => {
      if (signal.aborted) return;
      if (isFileChangedError(cause)) {
        feeding = false;
        if (restartCount < MAX_RESTARTS) {
          setRestarts({ attempt, count: restartCount + 1 });
        } else {
          fail(previewFailure(new PreviewError("textFileChanged"), "readFailed"));
        }
        return;
      }
      fail(previewFailure(cause, "readFailed"));
    };
    const paintFirstScreen = (screenText: string, complete: boolean) => {
      if (indexed || signal.aborted) return;
      const screen = firstScreenState(screenText, delimiter, complete);
      if (!screen) return;
      prefetched = true;
      setPages(screen.pages);
      setMeta(screen.meta);
    };
    const answerPull = async (engine: Worker) => {
      if (!feeding || !rangeFeed) return;
      try {
        if (!firstSent) {
          firstSent = true;
          // The first screen keeps the first range, so the worker gets a copy it can take over.
          const copy = rangeFeed.first.slice().buffer;
          // A Worker has no target origin.
          // oxlint-disable-next-line unicorn/require-post-message-target-origin
          engine.postMessage({ type: "chunk", bytes: copy }, [copy]);
          return;
        }
        const next = await rangeFeed.next();
        if (signal.aborted || !feeding) return;
        if (next === null) {
          // oxlint-disable-next-line unicorn/require-post-message-target-origin
          engine.postMessage({ type: "end" });
          return;
        }
        const bytes = toTransferable(next);
        // oxlint-disable-next-line unicorn/require-post-message-target-origin
        engine.postMessage({ type: "chunk", bytes }, [bytes]);
      } catch (cause) {
        failRead(cause);
      }
    };
    const onResult = (result: TextPreviewResult, engine: Worker) => {
      if (result.type === "pull") {
        void answerPull(engine);
      } else if (result.type === "copy") {
        copyPending.current?.resolve(result.text);
        copyPending.current = null;
      } else if (result.type === "error") {
        copyPending.current?.reject(new Error(result.message));
        copyPending.current = null;
        if (result.operation !== "copy") fail(result);
      } else if (result.type === "meta") {
        indexed = true;
        if (result.complete && !workerReady.current) {
          workerReady.current = true;
          if (copyPending.current?.waitingForIndex) {
            // oxlint-disable-next-line unicorn/require-post-message-target-origin
            engine.postMessage({ type: "copy" });
          }
        }
        if (prefetched) {
          // Keeps the painted first screen until the worker's own pages replace it.
          prefetched = false;
          requested.clear();
          for (const index of [0, 1]) {
            if (index * PREVIEW_PAGE_ROWS >= result.count) break;
            requested.add(index);
            // oxlint-disable-next-line unicorn/require-post-message-target-origin
            engine.postMessage({ type: "page", index });
          }
        }
        setMeta(result);
        if (result.complete) settle(true);
      } else {
        requested.delete(result.index);
        setPages((old) => withPage(old, result.index, result.rows));
      }
    };
    const startWorkerWith = (open: Extract<TextPreviewRequest, { type: "open" }>) =>
      startIndexWorker({
        open,
        attempt,
        signal,
        onStarted: (engine) => {
          worker.current = engine;
        },
        onResult,
        onFailure: fail,
      });
    // Two frames after the first screen paints, so the worker's start does not delay the paint.
    const scheduleWorker = (open: Extract<TextPreviewRequest, { type: "open" }>) => {
      const start = () => {
        if (!signal.aborted) void startWorkerWith(open);
      };
      if (prefetched) requestAnimationFrame(() => requestAnimationFrame(start));
      else start();
    };
    if (sourceFile !== undefined && sourceSize !== undefined) {
      announceLoadStart();
      const cacheKey = `${sourceFile.path}\n${sourceFile.size}\n${sourceFile.modifiedAt}`;
      const open = {
        type: "open",
        stream: true,
        sizeBytes: sourceSize,
        truncated: false,
        allowLargeFile,
        delimiter,
      } as const;
      if (sourceSize > LARGE_TEXT_MAX_BYTES && !allowLargeFile) {
        // The worker answers with the size and the file's range is never requested.
        void startWorkerWith(open);
      } else {
        const cached = recentFirstScreens.get(cacheKey);
        if (cached) paintFirstScreen(cached.text, cached.complete);
        void (async () => {
          try {
            rangeFeed = await openRangeFeed(sourceFile, {
              maxBytes: allowLargeFile ? Infinity : LARGE_TEXT_MAX_BYTES,
              signal,
            });
            if (signal.aborted) return;
            const complete = rangeFeed.sizeBytes <= rangeFeed.first.length;
            const decoded = decodeFileText(rangeFeed.first, { truncated: !complete });
            if (decoded.ok) {
              rememberFirstScreen(cacheKey, decoded.text, complete);
              paintFirstScreen(decoded.text, complete);
            }
            scheduleWorker({ ...open, sizeBytes: rangeFeed.sizeBytes });
          } catch (cause) {
            failRead(cause);
          }
        })();
      }
    } else if (text !== undefined) {
      // Only this bounded prefix is parsed on the window's thread. Indexing the whole text and
      // building later pages stay in the worker.
      paintFirstScreen(text.slice(0, FIRST_SCREEN_BYTES), text.length <= FIRST_SCREEN_BYTES);
      scheduleWorker({ type: "open", text, delimiter });
    }
    return () => {
      controller.abort();
      requested.clear();
      copyPending.current?.reject(new Error("Preview closed"));
      copyPending.current = null;
      worker.current = null;
      workerReady.current = false;
      clipboardSession.current = { writing: false };
    };
  }, [text, sourceFile, sourceSize, delimiter, attempt, allowLargeFile, restartCount]);
  const readContents = useCallback(
    () =>
      new Promise<string>((resolve, reject) => {
        const waitingForIndex = !workerReady.current;
        copyPending.current = { resolve, reject, waitingForIndex };
        // oxlint-disable-next-line unicorn/require-post-message-target-origin
        if (!waitingForIndex) worker.current?.postMessage({ type: "copy" });
      }),
    [],
  );
  // Select all plus Copy copies the whole file, which only the worker has. The write starts
  // within the copy gesture while the worker reads the text; a browser that refuses an
  // asynchronous write gets the text staged for the next Copy.
  const copyAll = useCallback(
    async (clipboard: DataTransfer) => {
      const session = clipboardSession.current;
      const available = text ?? session.staged;
      if (available !== undefined) {
        clipboard.setData("text/plain", available);
        delete session.staged;
        return;
      }
      if (session.writing || copyPending.current) {
        toast?.show(t("panels.file.preview.largeText.anotherCopy"));
        return;
      }
      session.writing = true;
      try {
        const contents = readContents();
        if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
          const data = contents.then((value) => new Blob([value], { type: "text/plain" }));
          void data.catch(() => undefined);
          try {
            await navigator.clipboard.write([new ClipboardItem({ "text/plain": data })]);
            session.writing = false;
            return;
          } catch {
            // A fresh native copy gesture can write the text if this async write is rejected.
          }
        }
        const staged = await contents;
        if (clipboardSession.current === session) {
          session.staged = staged;
          toast?.show(t("panels.file.preview.largeText.readyToCopy"));
        }
      } catch {
        if (clipboardSession.current === session) {
          toast?.error(t("panels.file.preview.largeText.copyFailed"));
        }
      }
      session.writing = false;
    },
    [readContents, t, text, toast],
  );
  const handleCopyAll = useCallback(
    (clipboard: DataTransfer) => {
      void copyAll(clipboard);
    },
    [copyAll],
  );
  const getRows = useCallback((page: number) => pages.get(page), [pages]);
  const loadPage = useCallback((page: number) => {
    if (pending.current.has(page)) return;
    pending.current.add(page);
    // A Worker has no target origin.
    // oxlint-disable-next-line unicorn/require-post-message-target-origin
    worker.current?.postMessage({ type: "page", index: page });
  }, []);
  if (error) {
    return (
      <PreviewFailureView
        failure={error}
        onRetry={error.code === "documentTooLarge" ? undefined : props.onRetry}
        onLoadAnyway={
          error.code === "documentTooLarge" && !allowLargeFile ? props.onLoadAnyway : undefined
        }
      >
        {props.failureActions}
      </PreviewFailureView>
    );
  }
  if (!meta || (meta.count > 0 && !pages.has(0))) return <FilePanelLoading />;
  const header = delimiter ? pages.get(0)?.[0] : undefined;
  return (
    <View style={styles.root}>
      <View style={styles.statusBar}>
        <Text style={styles.status} role="status" testID="table-preview-status">
          {statusText(t, i18n.language, meta, delimiter)}
        </Text>
      </View>
      {!meta.complete ? (
        <View style={styles.spinner}>
          <ThemedLoadingSpinner size="small" uniProps={foregroundMutedColor} />
        </View>
      ) : null}
      {meta.columnsTruncated ? (
        <PreviewNotice>{t("panels.file.preview.table.columnsLimited")}</PreviewNotice>
      ) : null}
      {meta.count > 0 ? (
        <ThemedVirtualTable
          name={props.name}
          count={meta.count}
          indexing={!meta.complete}
          onCopyAll={handleCopyAll}
          columns={meta.columns}
          header={header}
          source={!delimiter}
          revealLine={meta.complete ? (props.revealLine ?? null) : null}
          revealRequestId={props.revealRequestId ?? 0}
          getRows={getRows}
          loadPage={loadPage}
        />
      ) : (
        <View style={styles.empty}>
          <Text style={styles.emptyText}>{t("panels.file.preview.table.empty")}</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    position: "relative",
    flex: 1,
    minHeight: 0,
    flexDirection: "column",
  },
  statusBar: {
    minHeight: 40,
    flexShrink: 0,
    justifyContent: "center",
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  status: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    fontVariant: ["tabular-nums"],
  },
  spinner: {
    position: "absolute",
    right: theme.spacing[4],
    bottom: theme.spacing[3],
    zIndex: 20,
    pointerEvents: "none",
  },
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[6],
  },
  emptyText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
}));
