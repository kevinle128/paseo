// Ported from t3code (MIT), apps/mobile/src/features/files/ZipArchiveView.tsx @ 5769aab5. See ../LICENSE.t3code
import { useFileBytes, type PluginFile } from "@getpaseo/plugin/client";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import File from "lucide-react-native/icons/file";
import Folder from "lucide-react-native/icons/folder";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { FlatList, Keyboard, Text, View, type ListRenderItem } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SearchField } from "@/components/ui/search-field";
import { useAppActivelyVisible } from "@/hooks/use-app-visible";
import type { Theme } from "@/styles/theme";
import { FilePanelLoading } from "../../loading";
import type { BuiltinFilePanelProps } from "../../panels";
import { PreviewDownloadButton } from "../download-button";
import { previewByteLimit } from "../limits";
import { bytesKey } from "../office/bytes-key";
import { PreviewFailureView, PreviewPasswordPrompt } from "../preview-chrome";
import { previewDownloadFailure, previewFailure, type PreviewFailure } from "../preview-failure";
import { usePreviewReadCap } from "../read-cap";
import { ARCHIVE_ENTRY_MAX_BYTES } from "../zip/bounded-zip";
import { ArchiveEntryView } from "./archive-entry";
import { formatArchiveSize } from "./archive-size";
import { useArchiveDownload } from "./use-archive-download";
import { openZipArchive, type ZipArchiveResult } from "./zip-archive";
import {
  buildZipTree,
  flattenZipTree,
  zipFolderLabel,
  zipTreeNodeKey,
  type ZipEntry,
  type ZipTreeRow,
} from "./zip-tree";

const ENTRY_TOO_LARGE: PreviewFailure = {
  code: "archiveEntryTooLarge",
  message: "archiveEntryTooLarge",
};

const ThemedChevronRight = withUnistyles(ChevronRight);
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedFolder = withUnistyles(Folder);
const ThemedFile = withUnistyles(File);
const mutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

/** Archive on iOS, Android and GPUI for a ZIP: the folder tree, a filter and one entry at a time, all in memory. */
export function ZipArchivePanel(props: BuiltinFilePanelProps) {
  const onDownload = useArchiveDownload(props);
  return (
    <ZipArchivePreview
      file={props.file}
      hostId={props.host.id}
      cap={previewByteLimit("archive") ?? Infinity}
      onDownload={onDownload}
    />
  );
}

interface ZipArchivePreviewProps {
  readonly file: PluginFile;
  readonly hostId: string;
  readonly cap: number;
  readonly onDownload: () => void;
}

/**
 * The outer component owns the read cap and the retry count, so both outlive Try again. The inner
 * one is keyed by the count: Try again unmounts it and its new read opens the file again. Exported
 * so a test can give it a small cap.
 */
export function ZipArchivePreview({ file, hostId, cap, onDownload }: ZipArchivePreviewProps) {
  const readCap = usePreviewReadCap(file, cap, hostId);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  return (
    <ZipArchiveRead
      key={attempt}
      file={file}
      maxBytes={readCap.maxBytes}
      onLoadAnyway={readCap.loadAnyway}
      onRetry={retry}
      onDownload={onDownload}
    />
  );
}

function ZipArchiveRead(props: {
  readonly file: PluginFile;
  readonly maxBytes: number;
  readonly onLoadAnyway: () => void;
  readonly onRetry: () => void;
  readonly onDownload: () => void;
}) {
  const { file, maxBytes, onLoadAnyway, onRetry, onDownload } = props;
  const read = useFileBytes(file, { maxBytes });
  // Every failure keeps Download: the pane offered it for an archive before this preview existed.
  const download = useMemo(() => <PreviewDownloadButton onPress={onDownload} />, [onDownload]);
  if (read.status === "loading") return <FilePanelLoading />;
  if (read.status === "error") {
    const tooLarge = previewDownloadFailure(read.error);
    return (
      <PreviewFailureView
        failure={previewFailure(read.error, "fileLoadFailed")}
        onLoadAnyway={tooLarge ? onLoadAnyway : undefined}
        onRetry={onRetry}
        testID="archive-file-preview-failure"
      >
        {download}
      </PreviewFailureView>
    );
  }
  return (
    <ZipArchiveBody
      key={bytesKey(read.bytes)}
      bytes={read.bytes}
      fileName={file.name}
      onRetry={onRetry}
      download={download}
    />
  );
}

type ParseState =
  | { readonly status: "loading" }
  | ZipArchiveResult
  | { readonly status: "failed"; readonly failure: PreviewFailure };

interface ZipArchiveBodyProps {
  readonly bytes: Uint8Array;
  readonly fileName: string;
  readonly onRetry: () => void;
  readonly download: ReactNode;
}

function ZipArchiveBody({ bytes, fileName, onRetry, download }: ZipArchiveBodyProps) {
  const [password, setPassword] = useState<string | undefined>(undefined);
  const [result, setResult] = useState<ParseState>({ status: "loading" });
  const visible = useAppActivelyVisible();
  const pending = result.status === "loading";
  // Parses in this thread. An unmount, new bytes, a new password and the app leaving the
  // foreground each abort the parse and drop its result; a finished listing is kept.
  useEffect(() => {
    if (!visible || !pending) return;
    const abort = new AbortController();
    // `openZipArchive` only reads the buffer and never transfers it, so an exact buffer is passed
    // as it is. A view that is a part of a larger buffer, or a shared buffer, is copied with
    // `slice()`, which returns an array that owns its buffer.
    const exact =
      bytes.byteOffset === 0 &&
      bytes.byteLength === bytes.buffer.byteLength &&
      bytes.buffer instanceof ArrayBuffer;
    const buffer = exact ? bytes.buffer : bytes.slice().buffer;
    const parse = async () => {
      try {
        const next = await openZipArchive(buffer, abort.signal, password);
        if (!abort.signal.aborted) setResult(next);
      } catch (cause) {
        if (!abort.signal.aborted) {
          setResult({ status: "failed", failure: previewFailure(cause, "previewFailed") });
        }
      }
    };
    void parse();
    return () => abort.abort();
  }, [bytes, password, visible, pending]);
  const submitPassword = useCallback((value: string) => {
    setPassword(value);
    setResult({ status: "loading" });
  }, []);

  if (result.status === "loading") return <FilePanelLoading />;
  if (result.status === "locked") {
    return <PreviewPasswordPrompt incorrect={result.incorrect} onSubmit={submitPassword} />;
  }
  if (result.status === "failed") {
    return (
      <PreviewFailureView
        failure={result.failure}
        onRetry={onRetry}
        testID="archive-file-preview-failure"
      >
        {download}
      </PreviewFailureView>
    );
  }
  return (
    <ZipListing
      entries={result.entries}
      fileCount={result.fileCount}
      fileName={fileName}
      sizeBytes={bytes.byteLength}
      download={download}
    />
  );
}

interface ZipListingProps {
  readonly entries: readonly ZipEntry[];
  readonly fileCount: number;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly download: ReactNode;
}

function ZipListing({ entries, fileCount, fileName, sizeBytes, download }: ZipListingProps) {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [selected, setSelected] = useState<ZipEntry | null>(null);
  const tree = useMemo(() => buildZipTree(entries), [entries]);
  const rows = useMemo(() => flattenZipTree(tree, collapsed, query), [tree, collapsed, query]);
  const toggle = useCallback((path: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  }, []);
  const open = useCallback((entry: ZipEntry) => {
    Keyboard.dismiss();
    setSelected(entry);
  }, []);
  const close = useCallback(() => setSelected(null), []);
  const clear = useCallback(() => setQuery(""), []);
  // A filter shows every matching branch open, so folders read as expanded and do not toggle.
  const filtering = query.trim() !== "";
  const renderRow = useCallback<ListRenderItem<ZipTreeRow>>(
    ({ item }) => (
      <ZipRow
        row={item}
        collapsed={!filtering && collapsed.has(item.node.path)}
        filtering={filtering}
        locale={i18n.resolvedLanguage}
        onToggle={toggle}
        onOpen={open}
      />
    ),
    [collapsed, filtering, i18n.resolvedLanguage, open, toggle],
  );

  if (selected) {
    return (
      <ZipEntryScreen
        entry={selected}
        locale={i18n.resolvedLanguage}
        onBack={close}
        download={download}
      />
    );
  }
  const size = formatArchiveSize(sizeBytes, i18n.resolvedLanguage);
  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.title} numberOfLines={1}>
          {fileName}
        </Text>
        <Text style={styles.summary}>
          {`${t("panels.file.preview.archive.fileCount", { count: fileCount })} · ${t(`panels.file.preview.archive.${size.key}`, { size: size.size })}`}
        </Text>
      </View>
      <View style={styles.filter}>
        <SearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t("panels.file.preview.archive.filterPlaceholder", { count: fileCount })}
          accessibilityLabel={t("panels.file.preview.archive.filterFiles")}
          clearAccessibilityLabel={t("panels.file.preview.archive.clearFilter")}
          fullWidth
          size="sm"
        />
      </View>
      <ZipRows
        rows={rows}
        fileCount={fileCount}
        query={query}
        onClear={clear}
        renderRow={renderRow}
      />
    </View>
  );
}

const keyOfRow = (row: ZipTreeRow) => zipTreeNodeKey(row.node);

function ZipRows({
  rows,
  fileCount,
  query,
  onClear,
  renderRow,
}: {
  rows: readonly ZipTreeRow[];
  fileCount: number;
  query: string;
  onClear: () => void;
  renderRow: ListRenderItem<ZipTreeRow>;
}) {
  const { t } = useTranslation();
  if (rows.length > 0) {
    return (
      <FlatList
        data={rows}
        keyExtractor={keyOfRow}
        renderItem={renderRow}
        keyboardShouldPersistTaps="handled"
        style={styles.list}
      />
    );
  }
  if (fileCount === 0) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyTitle}>{t("panels.file.preview.archive.emptyZip")}</Text>
        <Text style={styles.emptyDetail}>{t("panels.file.preview.archive.emptyZipDetail")}</Text>
      </View>
    );
  }
  return (
    <View style={styles.empty}>
      <Text style={styles.emptyTitle}>{t("panels.file.preview.archive.noMatch", { query })}</Text>
      <Text style={styles.emptyDetail}>{t("panels.file.preview.archive.noMatchDetail")}</Text>
      <Button variant="outline" size="sm" onPress={onClear}>
        {t("panels.file.preview.archive.clearFilter")}
      </Button>
    </View>
  );
}

interface ZipRowProps {
  readonly row: ZipTreeRow;
  readonly collapsed: boolean;
  readonly filtering: boolean;
  readonly locale: string | undefined;
  readonly onToggle: (path: string) => void;
  readonly onOpen: (entry: ZipEntry) => void;
}

function ZipRow({ row, collapsed, filtering, locale, onToggle, onOpen }: ZipRowProps) {
  const { t } = useTranslation();
  const { node, depth } = row;
  const entry = node.entry;
  const folder = entry ? null : zipFolderLabel(node.label);
  const handlePress = useCallback(() => {
    if (entry) onOpen(entry);
    else if (!filtering) onToggle(node.path);
  }, [entry, filtering, node.path, onOpen, onToggle]);
  const indent = useMemo(() => ({ paddingLeft: 8 + depth * 18 }), [depth]);
  const accessibilityState = useMemo(
    () => (entry ? undefined : { expanded: !collapsed, disabled: filtering }),
    [entry, collapsed, filtering],
  );
  let trailing = "";
  if (entry) {
    const size = formatArchiveSize(entry.sizeBytes, locale);
    trailing = t(`panels.file.preview.archive.${size.key}`, { size: size.size });
  } else if (collapsed) {
    trailing = t("panels.file.preview.archive.files", { count: node.fileCount });
  }
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={
        entry ? entry.path : t("panels.file.preview.archive.folderLabel", { path: node.path })
      }
      accessibilityState={accessibilityState}
      onPress={handlePress}
      style={[styles.row, indent]}
    >
      <View style={styles.chevron}>{entry ? null : <FolderChevron collapsed={collapsed} />}</View>
      {entry ? (
        <ThemedFile size={16} uniProps={mutedColor} />
      ) : (
        <ThemedFolder size={16} uniProps={mutedColor} />
      )}
      <Text style={styles.name} numberOfLines={1}>
        {folder ? <Text style={styles.prefix}>{folder.prefix}</Text> : null}
        {folder ? folder.name : node.label}
      </Text>
      <Text style={styles.summary}>{trailing}</Text>
    </PressHighlight>
  );
}

function FolderChevron({ collapsed }: { collapsed: boolean }) {
  if (collapsed) return <ThemedChevronRight size={12} uniProps={mutedColor} />;
  return <ThemedChevronDown size={12} uniProps={mutedColor} />;
}

function ZipEntryScreen({
  entry,
  locale,
  onBack,
  download,
}: {
  entry: ZipEntry;
  locale: string | undefined;
  onBack: () => void;
  download: ReactNode;
}) {
  const { t } = useTranslation();
  const size = formatArchiveSize(entry.sizeBytes, locale);
  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Button
          variant="ghost"
          size="sm"
          leftIcon={ChevronLeft}
          accessibilityLabel={t("panels.file.preview.archive.backToArchive")}
          onPress={onBack}
        />
        <Text style={styles.title} numberOfLines={1}>
          {entry.path}
        </Text>
        <Text style={styles.summary}>
          {t(`panels.file.preview.archive.${size.key}`, { size: size.size })}
        </Text>
      </View>
      {entry.sizeBytes > ARCHIVE_ENTRY_MAX_BYTES ? (
        <PreviewFailureView failure={ENTRY_TOO_LARGE} testID="archive-entry-failure">
          {download}
        </PreviewFailureView>
      ) : (
        <ArchiveEntryView path={entry.path} bytes={entry.bytes} download={download} />
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, minHeight: 0 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  title: { flex: 1, minWidth: 0, color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  summary: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  filter: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  list: { flex: 1, minHeight: 0 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    minHeight: 44,
    paddingRight: theme.spacing[3],
  },
  chevron: { width: 16, alignItems: "center" },
  name: { flex: 1, minWidth: 0, color: theme.colors.foreground, fontSize: theme.fontSize.base },
  prefix: { color: theme.colors.foregroundMuted },
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[2],
    padding: theme.spacing[4],
  },
  emptyTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  emptyDetail: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
  },
}));
