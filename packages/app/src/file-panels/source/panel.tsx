import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  PluginFileDeletedError,
  useFileBytes,
  type PluginFilePanelParams,
} from "@getpaseo/plugin/client";
import type { BuiltinFilePanelProps } from "../panels";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { RetainedPanel } from "@/components/retained-panel";
import { Button } from "@/components/ui/button";
import { isWeb } from "@/constants/platform";
import { sourceFileBudgets } from "@/constants/resource-budget";
import { wholeReadLimit } from "@/constants/resource-budget-tables";
import { useAppSettings } from "@/hooks/use-settings";
import { useSessionStore } from "@/stores/session-store";
import { confirmDialog } from "@/utils/confirm-dialog";
import { formatFileSize } from "@/utils/format-file-size";
import type { Theme } from "@/styles/theme";
import { useAppActivelyVisible } from "@/hooks/use-app-visible";
import { FilePanelLoading } from "../loading";
import { PreviewFailureView, PreviewNotice } from "../preview/preview-chrome";
import { PreviewError, previewDownloadFailure, previewFailure } from "../preview/preview-failure";
import { decodeFileText, FILE_TEXT_PREVIEW_MAX_BYTES } from "../preview/text-decode";
import type { FileConflictAlertState } from "./conflict-alert";
import { FileEditorModel, getFileConflictCallout } from "./editor/model";
import { FileEditorView } from "./editor/view";
import { selectSourcePresentation } from "./readonly/presentation";
import { FileSourceView } from "./readonly/view";
import { LargeTextFile } from "./large-text-file";
import { ReadCapFailure } from "./read-cap-failure";
import { SourceDownloadButton } from "./source-download-button";
import { TextFileToolbar, type TextFileView } from "./toolbar";

// CodeMirror and native source rendering consume appearance as props. Subscribe at the
// rendering leaf so theme updates reconfigure it without replacing the editor/model.
const sourceAppearance = (theme: Theme) => ({
  theme: {
    colorScheme: theme.colorScheme,
    background: theme.colors.surface0,
    foreground: theme.colors.foreground,
    cursor: theme.colors.terminal.cursor,
    foregroundMuted: theme.colors.foregroundMuted,
    border: theme.colors.border,
    selection: theme.colors.terminal.selectionBackground,
    monoFont: theme.fontFamily.mono,
    codeFontSize: theme.fontSize.code,
    syntax: theme.colors.syntax,
  },
});
const ThemedFileEditorView = withUnistyles(FileEditorView, sourceAppearance);
export const ThemedFileSourceView = withUnistyles(FileSourceView, sourceAppearance);

/** The daemon refuses to write larger files. */
const MAX_EDITABLE_BYTES = 1024 * 1024;

/** A rendered view of the file's text: the panel's Preview, shown instead of its source. */
export interface TextFilePreviewProps {
  text: string;
  params: BuiltinFilePanelProps["params"];
  workspaceId: string;
  host: BuiltinFilePanelProps["host"];
  /** The text is the start of a larger file. */
  truncated?: boolean;
}

export type TextFilePanelProps = BuiltinFilePanelProps & {
  /** The panel's Preview; with one, the toolbar switches between Preview and Source. */
  preview?: ComponentType<TextFilePreviewProps>;
  /** The cap on the panel's read and its Load anyway; without it the read has no cap. */
  readCap?: { maxBytes: number; loadAnyway: () => void };
};

/**
 * What the Markdown, HTML and Source panels share: a toolbar over the file's Source view and, when
 * the panel passes one, its Preview. Both views show the one read of the file and, while editing, the one editor buffer, so switching
 * between them neither re-reads nor loses edits. Each view stays mounted once shown, so switching
 * back also returns to where it was scrolled. The exception is the HTML Preview on iOS: iOS
 * replaces the WebView of a hidden view, so the page loads again from the top. Edits files up to 1 MiB on web; shows larger files
 * and every file on native read-only. A file past the whole-read limit of the platform and host
 * opens in the windowed viewer on web, and shows its first MiB on native.
 */
export function TextFilePanel(props: TextFilePanelProps) {
  const readsRanges = useHostReadsFileRanges(props.host.id);
  const limit = wholeReadLimit(sourceFileBudgets, readsRanges);
  const size = props.file.size;
  const presentation = selectSourcePresentation({ size });
  if (size > limit || presentation === "unsupported") return <LargeTextRoute {...props} />;
  if (isWeb && size <= MAX_EDITABLE_BYTES && !isLegacyText(props.file)) {
    return <EditableTextFile {...props} limit={limit} />;
  }
  return <ReadonlyTextFile {...props} presentation={presentation} limit={limit} />;
}

// COMPAT(fileReadRange): added in v0.21.0, remove gate after 2027-06-12.
function useHostReadsFileRanges(hostId: string): boolean {
  return useSessionStore(
    (state) => state.sessions[hostId]?.serverInfo?.features?.fileReadRange === true,
  );
}

// The daemon labels text it cannot read as UTF-8 this way; such a file is decoded, never edited.
const isLegacyText = (file: BuiltinFilePanelProps["file"]) =>
  file.mimeType === "application/octet-stream";

/** The cap of the whole read: the panel's own cap and the host's whole-read limit, whichever is smaller. */
function readLimit(
  readCap: TextFilePanelProps["readCap"],
  limit: number,
): { maxBytes: number; byPanel: boolean } {
  const panel = readCap?.maxBytes ?? Infinity;
  return { maxBytes: Math.min(panel, limit), byPanel: panel <= limit };
}

/**
 * The view a panel with a preview shows. It opens on Preview, and on Source for a line target;
 * each later line target switches to Source again.
 */
function useTextFileView(
  params: PluginFilePanelParams,
  revision: number,
): [TextFileView, (view: TextFileView) => void] {
  const lineTarget = params.lineStart ? revision : null;
  const [view, setView] = useState<TextFileView>(lineTarget === null ? "preview" : "source");
  const [shownLineTarget, setShownLineTarget] = useState(lineTarget);
  if (lineTarget !== null && lineTarget !== shownLineTarget) {
    setShownLineTarget(lineTarget);
    setView("source");
  }
  return [view, setView];
}

/** A file past the whole-read limit: the windowed viewer on web, its first MiB on native. */
function LargeTextRoute(props: TextFilePanelProps) {
  const readsRanges = useHostReadsFileRanges(props.host.id);
  const [view, setView] = useTextFileView(props.params, props.revision);
  if (!readsRanges) return <UpdateHostForLargeText {...props} />;
  if (LargeTextFile) return <LargeTextFile {...props} view={view} onViewChange={setView} />;
  return <TruncatedTextFile {...props} view={view} onViewChange={setView} />;
}

/** A host without range reads cannot serve a file past its whole-read limit; the user updates it. */
function UpdateHostForLargeText({
  file,
  params,
  workspaceId,
  host,
}: Pick<BuiltinFilePanelProps, "file" | "params" | "workspaceId" | "host">) {
  const { t } = useTranslation();
  return (
    <View style={styles.centerState} testID="file-large-text-update-host">
      <Text style={styles.mutedText}>
        {t("panels.file.largeText.updateHost", { size: formatFileSize(sourceFileBudgets.plain) })}
      </Text>
      <Text style={styles.mutedText}>{formatFileSize(file.size)}</Text>
      <SourceDownloadButton file={file} params={params} workspaceId={workspaceId} host={host} />
    </View>
  );
}

/** The failure of a text file that is binary or in no supported encoding. A retry would read the same bytes. */
function LegacyTextFailure({
  file,
  params,
  workspaceId,
  host,
  reason,
}: Pick<BuiltinFilePanelProps, "file" | "params" | "workspaceId" | "host"> & {
  reason: "binary" | "notText";
}) {
  const failure = previewFailure(
    new PreviewError(reason === "binary" ? "textBinary" : "textNotUtf8"),
    "readFailed",
  );
  return (
    <PreviewFailureView failure={failure} testID="file-text-preview-failure">
      <SourceDownloadButton file={file} params={params} workspaceId={workspaceId} host={host} />
    </PreviewFailureView>
  );
}

/** The toolbar over the text's Preview and Source, which both stay mounted once shown. */
function TextBody({
  text,
  view,
  onViewChange,
  presentation,
  truncated,
  file,
  params,
  revision,
  workspaceId,
  host,
  preview: Preview,
}: TextFilePanelProps & {
  text: string;
  view: TextFileView;
  onViewChange: (view: TextFileView) => void;
  presentation: "highlighted" | "plain";
  truncated?: boolean;
}) {
  const sourceLocation = useMemo(
    () => ({ path: params.path, lineStart: params.lineStart, lineEnd: params.lineEnd }),
    [params.lineEnd, params.lineStart, params.path],
  );
  const lineCount = useMemo(() => text.split("\n").length, [text]);
  const showPreview = Preview !== undefined && view === "preview";
  return (
    <View style={styles.container}>
      <TextFileToolbar
        size={file.size}
        lineCount={lineCount}
        view={Preview ? view : undefined}
        onViewChange={Preview ? onViewChange : undefined}
      />
      {truncated ? (
        <TruncatedNotice file={file} params={params} workspaceId={workspaceId} host={host} />
      ) : null}
      {Preview ? (
        <RetainedPreview
          active={showPreview}
          preview={Preview}
          text={text}
          params={params}
          workspaceId={workspaceId}
          host={host}
          truncated={truncated}
        />
      ) : null}
      <RetainedView active={!showPreview}>
        <ThemedFileSourceView
          content={text}
          filename={params.path}
          location={sourceLocation}
          navigationRevision={revision}
          presentation={presentation}
        />
      </RetainedView>
    </View>
  );
}

function ReadonlyTextFile(
  props: TextFilePanelProps & { presentation: "highlighted" | "plain"; limit: number },
) {
  const { file, params, revision, workspaceId, host, readCap, presentation, limit } = props;
  const cap = readLimit(readCap, limit);
  const bytes = useFileBytes(file, { maxBytes: cap.maxBytes });
  const legacy = isLegacyText(file);
  const data = bytes.status === "ready" ? bytes.bytes : null;
  const decoded = useMemo(
    () => (data ? decodeFileText(data, { strict: legacy }) : null),
    [data, legacy],
  );
  const { t } = useTranslation();
  const [view, setView] = useTextFileView(params, revision);
  if (bytes.status === "loading") return <FilePanelLoading />;
  if (bytes.status === "error") {
    const tooLarge = previewDownloadFailure(bytes.error);
    if (tooLarge && readCap && cap.byPanel) {
      return (
        <ReadCapFailure
          file={file}
          params={params}
          workspaceId={workspaceId}
          host={host}
          failure={previewFailure(bytes.error, "fileLoadFailed")}
          onLoadAnyway={readCap.loadAnyway}
        />
      );
    }
    // The file grew past the whole-read limit after its stat.
    if (tooLarge) return <LargeTextRoute {...props} />;
    return (
      <View style={styles.centerState}>
        <Text style={styles.errorText}>{bytes.error.message || t("panels.file.failedToLoad")}</Text>
        <SourceDownloadButton file={file} params={params} workspaceId={workspaceId} host={host} />
      </View>
    );
  }
  if (decoded?.ok === false) return <LegacyTextFailure {...props} reason={decoded.reason} />;
  return (
    <TextBody
      {...props}
      text={decoded?.ok ? decoded.text : ""}
      view={view}
      onViewChange={setView}
      presentation={presentation}
    />
  );
}

/** Says the text is the first MiB of the file, with Download so a phone user can get all of it. */
function TruncatedNotice({
  file,
  params,
  workspaceId,
  host,
}: Pick<BuiltinFilePanelProps, "file" | "params" | "workspaceId" | "host">) {
  const { t } = useTranslation();
  return (
    <View>
      <PreviewNotice>
        {t("panels.file.preview.largeText.firstMegabyte", { size: formatFileSize(file.size) })}
      </PreviewNotice>
      <View style={styles.noticeAction}>
        <SourceDownloadButton file={file} params={params} workspaceId={workspaceId} host={host} />
      </View>
    </View>
  );
}

type TruncatedRead =
  | { version: number; text: string; truncated: boolean }
  | { version: number; failure: "binary" | "notText" }
  | { version: number; error: Error };

/**
 * The first MiB of a file past the whole-read limit, for platforms with no windowed viewer. It is
 * read through one range, decoded like the whole read, and followed while the file changes.
 */
export function TruncatedTextFile(
  props: TextFilePanelProps & { view: TextFileView; onViewChange: (view: TextFileView) => void },
) {
  const { file, params, workspaceId, host, view, onViewChange } = props;
  const { t } = useTranslation();
  const visible = useAppActivelyVisible();
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<TruncatedRead | null>(null);
  // The read effect tests the stored result without depending on it, which would rerun the read
  // after every stored result.
  const resultRef = useRef(result);
  useEffect(() => {
    resultRef.current = result;
  }, [result]);
  const activeRead = useRef<AbortController | null>(null);
  useEffect(
    () =>
      file.watch((event) => {
        if (event.type === "changed") {
          setVersion((current) => current + 1);
          return;
        }
        // A deleted file belongs to no version, so no later read replaces it until a change; a
        // read still in flight would show the deleted text.
        activeRead.current?.abort();
        setResult({ version: -1, error: new PluginFileDeletedError() });
      }),
    [file],
  );
  useEffect(() => {
    if (!visible || resultRef.current?.version === version) return;
    const controller = new AbortController();
    activeRead.current = controller;
    void (async () => {
      try {
        const range = await file.readRange(0, FILE_TEXT_PREVIEW_MAX_BYTES, {
          signal: controller.signal,
        });
        // The file can shrink after routing, so the range may hold all of it.
        const truncated = range.size > range.bytes.length;
        const decoded = decodeFileText(range.bytes, { strict: isLegacyText(file), truncated });
        if (controller.signal.aborted) return;
        setResult(
          decoded.ok
            ? { version, text: decoded.text, truncated }
            : { version, failure: decoded.reason },
        );
      } catch (cause) {
        if (controller.signal.aborted) return;
        setResult({ version, error: cause instanceof Error ? cause : new Error(String(cause)) });
      }
    })();
    return () => controller.abort();
  }, [file, version, visible]);
  if (result === null) return <FilePanelLoading />;
  if ("error" in result) {
    const message =
      result.error instanceof PluginFileDeletedError
        ? t("panels.file.notFound")
        : result.error.message || t("panels.file.failedToLoad");
    return (
      <View style={styles.centerState}>
        <Text style={styles.errorText}>{message}</Text>
        <SourceDownloadButton file={file} params={params} workspaceId={workspaceId} host={host} />
      </View>
    );
  }
  if ("failure" in result) return <LegacyTextFailure {...props} reason={result.failure} />;
  return (
    <TextBody
      {...props}
      text={result.text}
      view={view}
      onViewChange={onViewChange}
      presentation="plain"
      truncated={result.truncated}
    />
  );
}

function EditableTextFile(props: TextFilePanelProps & { limit: number }) {
  const { file, tab, params, revision, workspaceId, host, preview: Preview, limit } = props;
  const { settings } = useAppSettings();
  const { t } = useTranslation();
  const [model] = useState(() => new FileEditorModel({ file, maxBytes: limit }));
  const [view, setView] = useTextFileView(params, revision);
  const [cursor, setCursor] = useState({ line: 1, column: 1 });
  const [vimMode, setVimMode] = useState<string | null>(settings.vimKeybindings ? "NORMAL" : null);
  const snapshot = useSyncExternalStore(model.subscribe, model.getSnapshot, model.getSnapshot);

  useEffect(() => {
    model.open();
    return () => model.dispose({ flush: true });
  }, [model]);
  useEffect(() => {
    tab.setModified(snapshot.modified);
  }, [snapshot.modified, tab]);

  const handleReload = useCallback(() => {
    if (!snapshot.modified) {
      void model.reload();
      return;
    }
    void (async () => {
      const confirmed = await confirmDialog({
        title: t("panels.file.editor.reloadTitle"),
        message: t("panels.file.editor.reloadMessage"),
        confirmLabel: t("panels.file.editor.reload"),
        destructive: true,
      });
      if (confirmed) void model.reload();
    })();
  }, [model, snapshot.modified, t]);
  const handleOverwrite = useCallback(() => void model.overwrite(), [model]);
  const handleRetry = useCallback(() => void model.reload(), [model]);
  const editorLocation = useMemo(
    () => ({ path: params.path, lineStart: params.lineStart, lineEnd: params.lineEnd }),
    [params.lineEnd, params.lineStart, params.path],
  );

  // The file grew past the whole-read limit after its stat.
  if (snapshot.tooLarge) return <LargeTextRoute {...props} />;
  if (snapshot.status === "loading") return <FilePanelLoading />;
  if (snapshot.status === "failed") {
    return (
      <View style={styles.centerState}>
        <Text style={styles.errorText}>{snapshot.error ?? t("panels.file.failedToLoad")}</Text>
        <Button variant="outline" onPress={handleRetry}>
          {t("common.actions.retry")}
        </Button>
        <SourceDownloadButton file={file} params={params} workspaceId={workspaceId} host={host} />
      </View>
    );
  }

  const callout = getFileConflictCallout(snapshot);
  let conflict: FileConflictAlertState | null = null;
  if (callout?.kind === "deleted") conflict = { kind: "deleted" };
  else if (callout) {
    conflict = {
      kind: "changed",
      canOverwrite: callout.canOverwrite,
      onReload: handleReload,
      onOverwrite: handleOverwrite,
    };
  }
  const showPreview = Preview !== undefined && view === "preview";
  return (
    <View style={styles.container}>
      <TextFileToolbar
        size={file.size}
        lineCount={snapshot.content.split("\n").length}
        view={Preview ? view : undefined}
        onViewChange={Preview ? setView : undefined}
        editorStatus={snapshot.status}
        cursor={showPreview ? undefined : cursor}
        vimMode={showPreview ? null : vimMode}
        conflict={conflict}
      />
      {Preview ? (
        <RetainedPreview
          active={showPreview}
          preview={Preview}
          text={snapshot.content}
          params={params}
          workspaceId={workspaceId}
          host={host}
        />
      ) : null}
      <RetainedView active={!showPreview}>
        <SourceEditor
          model={model}
          filename={params.path}
          location={editorLocation}
          navigationRevision={revision}
          vimEnabled={settings.vimKeybindings}
          onCursorChange={setCursor}
          onVimModeChange={setVimMode}
        />
      </RetainedView>
    </View>
  );
}

/**
 * A view of the panel that stays mounted, hidden, while the other view shows, so switching back
 * returns to the same scroll offset. It mounts the first time it shows.
 */
function RetainedView({ active, children }: { active: boolean; children: ReactNode }) {
  const [shown, setShown] = useState(active);
  if (active && !shown) setShown(true);
  if (!shown) return null;
  return (
    <RetainedPanel active={active} style={styles.view}>
      {children}
    </RetainedPanel>
  );
}

/**
 * The Preview, retained like the Source. While hidden it keeps the text it last showed, so
 * editing in Source does not render the hidden Preview on every change.
 */
function RetainedPreview({
  active,
  preview: Preview,
  text,
  params,
  workspaceId,
  host,
  truncated,
}: TextFilePreviewProps & { active: boolean; preview: ComponentType<TextFilePreviewProps> }) {
  const [shownText, setShownText] = useState(text);
  if (active && shownText !== text) setShownText(text);
  const previewText = active ? text : shownText;
  const preview = useMemo(
    () => (
      <Preview
        text={previewText}
        params={params}
        workspaceId={workspaceId}
        host={host}
        truncated={truncated}
      />
    ),
    [Preview, previewText, params, workspaceId, host, truncated],
  );
  return <RetainedView active={active}>{preview}</RetainedView>;
}

/** The editor over the panel's buffer. Each mount shows Loading until the editor shows the text. */
function SourceEditor(props: Omit<ComponentProps<typeof ThemedFileEditorView>, "onReady">) {
  const [ready, setReady] = useState(false);
  const handleReady = useCallback(() => setReady(true), []);
  return (
    <View style={styles.editor}>
      <ThemedFileEditorView {...props} onReady={handleReady} />
      {ready ? null : <FilePanelLoading />}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, minHeight: 0 },
  view: { minHeight: 0 },
  editor: { flex: 1, minHeight: 0 },
  centerState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[3],
    padding: theme.spacing[4],
  },
  noticeAction: { alignItems: "center", paddingBottom: theme.spacing[2] },
  mutedText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  errorText: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
}));
