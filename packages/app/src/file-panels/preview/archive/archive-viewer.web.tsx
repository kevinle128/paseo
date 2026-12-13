// Ported from t3code (MIT), apps/web/src/components/files/BinaryViewer.tsx @ 5769aab5. See ../LICENSE.t3code
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import File from "lucide-react-native/icons/file";
import Folder from "lucide-react-native/icons/folder";
import { useCallback, useEffect, useMemo, useReducer, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { previewEngineUrl } from "@/file-preview/engines/engine-url";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import type { Theme } from "@/styles/theme";
import { FilePanelLoading } from "../../loading";
import { engineFailure } from "../engine-failure";
import { PreviewFailureView, PreviewPasswordPrompt } from "../preview-chrome";
import { PreviewError, type PreviewFailure } from "../preview-failure";
import { selectRenderedContentOnSelectAll } from "../select-all.web";
import { startWorker } from "../start-worker.web";
import {
  formatArchiveModifiedDate,
  type ArchiveEntry,
  type ArchiveWorkerRequest,
  type ArchiveWorkerResult,
} from "./archive-protocol";
import { ArchiveEntryView } from "./archive-entry";
import { archiveFolderRows, archiveRowKey, type ArchiveRow } from "./archive-rows";
import { formatArchiveSize } from "./archive-size";

/** How long opening the archive may take, in milliseconds. */
const OPEN_TIMEOUT_MS = 30_000;
/** How long reading one entry may take, in milliseconds. */
const ENTRY_TIMEOUT_MS = 15_000;

const ThemedFolder = withUnistyles(Folder);
const ThemedFile = withUnistyles(File);
const mutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

interface OpenEntry {
  readonly path: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

interface ViewerState {
  readonly archive: readonly ArchiveEntry[] | null;
  /** The volume name of a disk image; it titles the listing. */
  readonly volume: string | null;
  readonly entry: OpenEntry | null;
  readonly folder: string;
  readonly selectedPath: string | null;
  readonly busy: boolean;
  /** `null` when no password is asked for; otherwise whether the last password was wrong. */
  readonly incorrectPassword: boolean | null;
  readonly failure: PreviewFailure | null;
  /** The worker stopped (timeout, crash): only Try again, which starts a new one, recovers. */
  readonly workerStopped: boolean;
}

type ViewerAction =
  | { readonly type: "restart" }
  | { readonly type: "busy" }
  | { readonly type: "settled" }
  | { readonly type: "password"; readonly incorrect: boolean }
  | { readonly type: "unlocking" }
  | {
      readonly type: "archive";
      readonly entries: readonly ArchiveEntry[];
      readonly volume: string | null;
    }
  | { readonly type: "entry"; readonly entry: OpenEntry }
  | { readonly type: "failure"; readonly failure: PreviewFailure; readonly workerStopped?: true }
  | { readonly type: "openFolder"; readonly folder: string }
  | { readonly type: "selectEntry"; readonly path: string }
  | { readonly type: "back" };

const INITIAL_STATE: ViewerState = {
  archive: null,
  volume: null,
  entry: null,
  folder: "",
  selectedPath: null,
  busy: true,
  incorrectPassword: null,
  failure: null,
  workerStopped: false,
};

function viewerReducer(state: ViewerState, action: ViewerAction): ViewerState {
  switch (action.type) {
    case "restart":
      return INITIAL_STATE;
    case "busy":
      return { ...state, busy: true, failure: null };
    case "settled":
      return { ...state, busy: false };
    case "password":
      return { ...state, busy: false, incorrectPassword: action.incorrect };
    case "unlocking":
      return { ...state, incorrectPassword: null };
    case "archive":
      return { ...state, busy: false, archive: action.entries, volume: action.volume };
    case "entry":
      return { ...state, busy: false, entry: action.entry };
    case "failure":
      return {
        ...state,
        busy: false,
        // A stopped worker cannot take a password, so the prompt gives way to Try again.
        incorrectPassword: action.workerStopped ? null : state.incorrectPassword,
        failure: action.failure,
        workerStopped: state.workerStopped || action.workerStopped === true,
      };
    case "openFolder":
      return { ...state, folder: action.folder };
    case "selectEntry":
      return { ...state, selectedPath: action.path, entry: null, busy: true, failure: null };
    case "back":
      if (state.workerStopped) return state;
      if (state.selectedPath !== null) {
        return { ...state, selectedPath: null, entry: null, failure: null, busy: false };
      }
      return {
        ...state,
        folder: state.folder.replace(/(?:[^/]+)?\/$/, ""),
        entry: null,
        failure: null,
      };
  }
}

export interface ArchiveViewerProps {
  readonly bytes: Uint8Array;
  readonly name: string;
  /** Try again count: 0 first, then 1, 2, and so on. It makes the worker URL fresh. */
  readonly attempt: number;
  readonly onRetry: () => void;
  /** The Download button of the panel, shown in every failure so a file the viewer cannot read can be saved. */
  readonly download: ReactNode;
}

/**
 * Lists one archive from a worker and opens its entries in the same panel. The worker holds the
 * decoded entries; nothing is written to disk. The caller mounts a new viewer, keyed by the bytes,
 * for each new byte array.
 */
export function ArchiveViewer({ bytes, name, attempt, onRetry, download }: ArchiveViewerProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage;
  const [state, dispatch] = useReducer(viewerReducer, INITIAL_STATE);
  const workerRef = useRef<Worker | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const failRef = useRef<(cause: unknown) => void>(() => undefined);
  // The worker answers entry requests in order; replies to entries the user left are dropped.
  const entryRepliesRef = useRef({ pending: 0, dismissed: 0 });

  const clearTimer = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);
  const send = useCallback(
    (request: ArchiveWorkerRequest) => {
      dispatch({ type: "busy" });
      clearTimer();
      timerRef.current = setTimeout(
        () => failRef.current(new PreviewError("timeout")),
        ENTRY_TIMEOUT_MS,
      );
      workerRef.current?.postMessage(request);
    },
    [clearTimer],
  );

  // Own the worker, its message stream and its timeout for these bytes.
  useEffect(() => {
    const controller = new AbortController();
    let worker: Worker | undefined;
    entryRepliesRef.current = { pending: 0, dismissed: 0 };
    dispatch({ type: "restart" });
    const stop = () => {
      controller.abort();
      clearTimer();
      worker?.terminate();
      workerRef.current = null;
    };
    const fail = (cause: unknown) => {
      if (!controller.signal.aborted) {
        dispatch({ type: "failure", failure: engineFailure(cause), workerStopped: true });
      }
      stop();
    };
    failRef.current = fail;
    const start = async () => {
      const engines = await ensurePreviewEngines();
      // A cleanup that runs while the engines load must not start a worker afterwards.
      if (controller.signal.aborted) return;
      const opened = startWorker(previewEngineUrl(engines.urls.archiveWorker, attempt));
      worker = opened;
      workerRef.current = opened;
      timerRef.current = setTimeout(() => fail(new PreviewError("timeout")), OPEN_TIMEOUT_MS);
      opened.addEventListener("error", () => fail(new PreviewError("engineStopped")));
      opened.addEventListener("messageerror", () => fail(new PreviewError("engineUnreadable")));
      opened.addEventListener("message", (event: MessageEvent<ArchiveWorkerResult>) => {
        if (controller.signal.aborted) return;
        const result = event.data;
        const replies = entryRepliesRef.current;
        if (replies.pending > 0 && (result.type === "entry" || result.type === "error")) {
          replies.pending -= 1;
          if (replies.dismissed > 0) {
            replies.dismissed -= 1;
            return;
          }
        }
        clearTimer();
        if (result.type === "password") {
          dispatch({ type: "password", incorrect: result.incorrect });
        } else if (result.type === "error") {
          const { type: _type, ...failure } = result;
          dispatch({ type: "failure", failure });
        } else if (result.type === "archive") {
          dispatch({ type: "archive", entries: result.entries, volume: result.volume ?? null });
        } else {
          dispatch({ type: "entry", entry: { path: result.path, bytes: result.bytes } });
        }
      });
      // The bytes may be shared with the file session, so the worker takes a copy.
      const copy = bytes.slice();
      opened.postMessage(
        { type: "open", name, bytes: copy.buffer } satisfies ArchiveWorkerRequest,
        [copy.buffer],
      );
    };
    start().catch((cause: unknown) => fail(cause));
    return stop;
  }, [bytes, name, attempt, clearTimer]);

  const submitPassword = useCallback(
    (password: string) => {
      dispatch({ type: "unlocking" });
      send({ type: "unlock", password });
    },
    [send],
  );
  const openRow = useCallback(
    (row: ArchiveRow) => {
      if (row.directory) {
        dispatch({ type: "openFolder", folder: `${row.path}/` });
        return;
      }
      entryRepliesRef.current.pending += 1;
      dispatch({ type: "selectEntry", path: row.path });
      send({ type: "entry", path: row.entryPath });
    },
    [send],
  );
  const goBack = useCallback(() => {
    const replies = entryRepliesRef.current;
    if (state.selectedPath !== null && replies.pending > replies.dismissed) {
      replies.dismissed += 1;
      clearTimer();
    }
    dispatch({ type: "back" });
  }, [clearTimer, state.selectedPath]);

  const rows = useMemo(
    () => (state.archive ? archiveFolderRows(state.archive, state.folder) : []),
    [state.archive, state.folder],
  );
  const count = state.archive?.length ?? 0;
  const archiveSize = formatArchiveSize(bytes.byteLength, locale);
  const formatCount = new Intl.NumberFormat(locale).format(count);
  const summary = state.archive
    ? `${t("panels.file.preview.archive.entries", { count, formatted: formatCount })} · ${t(`panels.file.preview.archive.${archiveSize.key}`, { size: archiveSize.size })}`
    : "";
  const title =
    state.selectedPath ??
    (state.folder || state.volume || t("panels.file.preview.archive.archiveContents"));

  return (
    <View style={styles.container}>
      {state.archive ? (
        <View style={styles.header}>
          <Button
            variant="ghost"
            size="sm"
            leftIcon={ChevronLeft}
            accessibilityLabel={
              state.selectedPath
                ? t("panels.file.preview.archive.backToArchive")
                : t("panels.file.preview.archive.parentFolder")
            }
            disabled={state.workerStopped || (!state.selectedPath && !state.folder)}
            onPress={goBack}
          />
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          <Text style={styles.summary}>{summary}</Text>
        </View>
      ) : null}
      <ViewerBody
        state={state}
        rows={rows}
        locale={locale}
        download={download}
        onRetry={onRetry}
        onSubmitPassword={submitPassword}
        onOpen={openRow}
      />
    </View>
  );
}

interface ViewerBodyProps {
  readonly state: ViewerState;
  readonly rows: readonly ArchiveRow[];
  readonly locale: string | undefined;
  readonly download: ReactNode;
  readonly onRetry: () => void;
  readonly onSubmitPassword: (password: string) => void;
  readonly onOpen: (row: ArchiveRow) => void;
}

/** What the panel shows under the header: password form, failure, loading, an entry or the table. */
function ViewerBody({
  state,
  rows,
  locale,
  download,
  onRetry,
  onSubmitPassword,
  onOpen,
}: ViewerBodyProps) {
  if (state.incorrectPassword !== null) {
    return (
      <PreviewPasswordPrompt incorrect={state.incorrectPassword} onSubmit={onSubmitPassword} />
    );
  }
  if (state.failure) {
    return (
      <PreviewFailureView
        failure={state.failure}
        onRetry={state.selectedPath === null || state.workerStopped ? onRetry : undefined}
        testID="archive-viewer-failure"
      >
        {download}
      </PreviewFailureView>
    );
  }
  if (state.busy) return <FilePanelLoading />;
  if (state.selectedPath !== null) {
    if (!state.entry) return null;
    return (
      <div onKeyDown={selectRenderedContentOnSelectAll} tabIndex={-1} style={DIV_STYLE}>
        <ArchiveEntryView
          key={state.entry.path}
          path={state.entry.path}
          bytes={state.entry.bytes}
          download={download}
        />
      </div>
    );
  }
  if (!state.archive) return null;
  return (
    <div onKeyDown={selectRenderedContentOnSelectAll} tabIndex={-1} style={DIV_STYLE}>
      <ArchiveTable rows={rows} folder={state.folder} locale={locale} onOpen={onOpen} />
    </div>
  );
}

const DIV_STYLE = {
  display: "flex",
  flexDirection: "column",
  flex: 1,
  minHeight: 0,
  outline: "none",
} as const;

function ArchiveTable({
  rows,
  folder,
  locale,
  onOpen,
}: {
  rows: readonly ArchiveRow[];
  folder: string;
  locale: string | undefined;
  onOpen: (row: ArchiveRow) => void;
}) {
  const { t } = useTranslation();
  return (
    <View
      role="table"
      aria-label={t("panels.file.preview.archive.entriesTable")}
      style={styles.table}
    >
      <View role="row" style={styles.row}>
        <Text role="columnheader" style={[styles.headerCell, styles.nameCell]}>
          {t("panels.file.preview.archive.name")}
        </Text>
        <Text role="columnheader" style={[styles.headerCell, styles.sizeHeader]}>
          {t("panels.file.preview.archive.size")}
        </Text>
        <Text role="columnheader" style={[styles.headerCell, styles.dateHeader]}>
          {t("panels.file.preview.archive.modified")}
        </Text>
      </View>
      <ScrollView style={styles.scroll}>
        {rows.map((row) => (
          <ArchiveTableRow
            key={archiveRowKey(row)}
            row={row}
            folder={folder}
            locale={locale}
            onOpen={onOpen}
          />
        ))}
        {rows.length === 0 ? (
          <Text style={styles.empty}>{t("panels.file.preview.archive.folderEmpty")}</Text>
        ) : null}
      </ScrollView>
    </View>
  );
}

function ArchiveTableRow({
  row,
  folder,
  locale,
  onOpen,
}: {
  row: ArchiveRow;
  folder: string;
  locale: string | undefined;
  onOpen: (row: ArchiveRow) => void;
}) {
  const { t } = useTranslation();
  const size = formatArchiveSize(row.size, locale);
  const handlePress = useCallback(() => onOpen(row), [onOpen, row]);
  return (
    <View role="row" style={styles.row}>
      <View role="cell" style={styles.nameCell}>
        <PressHighlight role="button" style={styles.nameButton} onPress={handlePress}>
          {row.directory ? (
            <ThemedFolder size={16} uniProps={mutedColor} />
          ) : (
            <ThemedFile size={16} uniProps={mutedColor} />
          )}
          <Text style={styles.name} numberOfLines={1}>
            {row.path.slice(folder.length)}
          </Text>
          {row.link ? <Text style={styles.link} numberOfLines={1}>{`→ ${row.link}`}</Text> : null}
        </PressHighlight>
      </View>
      <View role="cell" style={styles.sizeCell}>
        <Text style={styles.value}>
          {t(`panels.file.preview.archive.${size.key}`, { size: size.size })}
        </Text>
      </View>
      <View role="cell" style={styles.dateCell}>
        <Text style={styles.value}>{formatArchiveModifiedDate(row.modified, locale)}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, minHeight: 0 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  title: { flex: 1, minWidth: 0, color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  summary: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  table: { flex: 1, minHeight: 0 },
  scroll: { flex: 1, minHeight: 0 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  headerCell: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  nameCell: { flex: 1, minWidth: 0 },
  sizeHeader: { width: 96, textAlign: "right" },
  dateHeader: { width: 112, textAlign: "right" },
  sizeCell: { width: 96, alignItems: "flex-end", paddingHorizontal: theme.spacing[3] },
  dateCell: { width: 112, alignItems: "flex-end", paddingHorizontal: theme.spacing[3] },
  nameButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  name: { flexShrink: 1, color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  link: { flexShrink: 4, color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  value: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  empty: {
    padding: theme.spacing[4],
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
