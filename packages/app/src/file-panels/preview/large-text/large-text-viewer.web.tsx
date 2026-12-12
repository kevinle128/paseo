// Ported from t3code (MIT), apps/web/src/components/files/LargeTextViewer.tsx @ 5769aab5. See ../LICENSE.t3code
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { previewEngineUrl } from "@/file-preview/engines/engine-url";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import type { Theme } from "@/styles/theme";
import { formatFileSize } from "@/utils/format-file-size";
import { FilePanelLoading } from "../../loading";
import { parseDelimitedPreview, type PreviewDelimiter } from "../delimited/delimited";
import type { PreviewFailure } from "../preview-failure";
import { PreviewFailureView, PreviewNotice } from "../preview-chrome";
import { LARGE_TEXT_MAX_COLUMNS, PREVIEW_PAGE_ROWS, type TextPreviewResult } from "./protocol";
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
  // A byte range can end inside a quoted record or a UTF-8 character.
  if (!complete) rows.pop();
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

const ENGINE_UNREADABLE: PreviewFailure = {
  code: "engineUnreadable",
  message: "engineUnreadable",
};

/**
 * Starts the indexing worker once the engine host is loaded. The worker ends with the signal.
 * A host that cannot load, or a worker script that cannot load, is an `engineUnreadable` failure.
 */
async function startIndexWorker(input: {
  text: string;
  delimiter: PreviewDelimiter | null;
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
  } catch {
    if (!signal.aborted) input.onFailure(ENGINE_UNREADABLE);
    return;
  }
  if (signal.aborted) return;
  const engine = new Worker(previewEngineUrl(engines.urls.largeTextWorker, input.attempt), {
    type: "module",
  });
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
    if (!signal.aborted) input.onFailure(ENGINE_UNREADABLE);
  });
  // A Worker has no target origin.
  // oxlint-disable-next-line unicorn/require-post-message-target-origin
  engine.postMessage({ type: "open", text: input.text, delimiter: input.delimiter });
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
  readonly text: string;
  readonly delimiter: PreviewDelimiter | null;
  /** Try again count: each attempt starts the worker from a fresh URL. */
  readonly attempt: number;
  readonly onRetry: () => void;
  /** Extra actions beside Try again on the failure view, such as Download. */
  readonly failureActions?: ReactNode;
  readonly revealLine?: number | null;
  readonly revealRequestId?: number;
}

export function LargeTextViewer(props: LargeTextViewerProps) {
  const { t, i18n } = useTranslation();
  const { text, delimiter, attempt } = props;
  const [meta, setMeta] = useState<Meta | null>(null);
  const [pages, setPages] = useState<PageMap>(() => new Map());
  const [error, setError] = useState<PreviewFailure | null>(null);
  const worker = useRef<Worker | null>(null);
  const pending = useRef(new Set<number>());
  // Own the indexing worker, discarding its replies when the text changes or the viewer unmounts.
  useEffect(() => {
    // A replacement text must discard the previous worker's error and pages.
    // oxlint-disable-next-line react/set-state-in-effect
    setError(null);
    setMeta(null);
    setPages(new Map());
    const requested = pending.current;
    const controller = new AbortController();
    let prefetched = false;
    const onResult = (result: TextPreviewResult, engine: Worker) => {
      if (result.type === "error") {
        setError(result);
      } else if (result.type === "meta") {
        if (prefetched) {
          // Keeps the painted first screen until the worker's own pages replace it.
          prefetched = false;
          requested.clear();
          for (const index of [0, 1]) {
            if (index * PREVIEW_PAGE_ROWS >= result.count) break;
            requested.add(index);
            // A Worker has no target origin.
            // oxlint-disable-next-line unicorn/require-post-message-target-origin
            engine.postMessage({ type: "page", index });
          }
        }
        setMeta(result);
      } else {
        requested.delete(result.index);
        setPages((old) => withPage(old, result.index, result.rows));
      }
    };
    const start = () => {
      if (controller.signal.aborted) return;
      void startIndexWorker({
        text,
        delimiter,
        attempt,
        signal: controller.signal,
        onStarted: (engine) => {
          worker.current = engine;
        },
        onResult,
        onFailure: setError,
      });
    };
    // Only this bounded prefix is parsed on the window's thread. Indexing the whole text and
    // building later pages stay in the worker.
    const screen = firstScreenState(
      text.slice(0, FIRST_SCREEN_BYTES),
      delimiter,
      text.length <= FIRST_SCREEN_BYTES,
    );
    if (screen) {
      prefetched = true;
      setPages(screen.pages);
      setMeta(screen.meta);
      requestAnimationFrame(() => requestAnimationFrame(start));
    } else start();
    return () => {
      controller.abort();
      requested.clear();
    };
  }, [text, delimiter, attempt]);
  const copyAll = useCallback(
    (clipboard: DataTransfer) => {
      clipboard.setData("text/plain", text);
    },
    [text],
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
      <PreviewFailureView failure={error} onRetry={props.onRetry}>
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
          onCopyAll={copyAll}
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
