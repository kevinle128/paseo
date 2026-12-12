import type { PluginFile } from "@getpaseo/plugin/client";
import { useFileBytes } from "@getpaseo/plugin/client";
import Download from "lucide-react-native/icons/download";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import { FilePanelLoading } from "../../loading";
import type { BuiltinFilePanelProps } from "../../panels";
import { previewByteLimit } from "../limits";
import { PreviewFailureView } from "../preview-chrome";
import { previewDownloadFailure, previewFailure } from "../preview-failure";
import { usePreviewReadCap } from "../read-cap";
import { useFilePreviewDownload } from "../use-file-preview-download";
import { bytesKey } from "./bytes-key";
import { OpenXmlViewer } from "./open-xml-viewer.web";
import { WordDocumentView } from "./word-document-view.web";

interface DocxReadProps {
  file: PluginFile;
  maxBytes: number;
  onLoadAnyway: () => void;
  attempt: number;
  onRetry: () => void;
  onDownload: () => void;
}

/** Word: the document's pages, laid out and painted by the engine in a worker. */
export function DocxFilePanel({ file, host, workspaceId, params }: BuiltinFilePanelProps) {
  const workspaceRoot = useWorkspaceDirectory(host.id, workspaceId) ?? "";
  const download = useFilePreviewDownload({
    serverId: host.id,
    workspaceId,
    workspaceRoot,
    path: params.path,
    fileName: file.name,
  });
  return (
    <DocxPreview
      file={file}
      hostId={host.id}
      cap={previewByteLimit("docx") ?? Infinity}
      onDownload={download}
    />
  );
}

/**
 * The outer component owns the cap and the retry count, so both outlive Try again. The inner one
 * is keyed by the count: Try again unmounts it and its new read opens the file again, after a
 * read error and after a worker error alike. Exported so a test can give it a small cap.
 */
export function DocxPreview({
  file,
  hostId,
  cap,
  onDownload,
}: {
  file: PluginFile;
  hostId: string;
  cap: number;
  onDownload: () => void;
}) {
  const readCap = usePreviewReadCap(file, cap, hostId);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  return (
    <DocxRead
      key={attempt}
      file={file}
      maxBytes={readCap.maxBytes}
      onLoadAnyway={readCap.loadAnyway}
      attempt={attempt}
      onRetry={retry}
      onDownload={onDownload}
    />
  );
}

function DocxRead({ file, maxBytes, onLoadAnyway, attempt, onRetry, onDownload }: DocxReadProps) {
  const { t } = useTranslation();
  const read = useFileBytes(file, { maxBytes });
  // Every failure keeps Download: the pane offered it for a Word file before this preview existed.
  const downloadButton = useMemo(
    () => (
      <Button
        variant="outline"
        size="sm"
        leftIcon={Download}
        onPress={onDownload}
        testID="file-preview-download"
      >
        {t("workspace.fileActions.download")}
      </Button>
    ),
    [onDownload, t],
  );
  if (read.status === "loading") return <FilePanelLoading />;
  if (read.status === "error") {
    const tooLarge = previewDownloadFailure(read.error);
    return (
      <PreviewFailureView
        failure={previewFailure(read.error, "fileLoadFailed")}
        onLoadAnyway={tooLarge ? onLoadAnyway : undefined}
        onRetry={onRetry}
      >
        {downloadButton}
      </PreviewFailureView>
    );
  }
  // A new file version is a new byte array, so it mounts a viewer with no state of the old one.
  return (
    <OpenXmlViewer
      key={bytesKey(read.bytes)}
      bytes={read.bytes}
      kind="docx"
      Viewer={WordDocumentView}
      fitToWidth
      attempt={attempt}
      onRetry={onRetry}
      failureActions={downloadButton}
    />
  );
}
