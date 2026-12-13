import { useFileBytes, type PluginFile } from "@getpaseo/plugin/client";
import { useCallback, useMemo, useState } from "react";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import { FilePanelLoading } from "../../loading";
import type { BuiltinFilePanelProps } from "../../panels";
import { PreviewDownloadButton } from "../download-button";
import { PreviewPositionKey, previewPositionKey } from "../large-text/position-memory";
import { previewByteLimit } from "../limits";
import { bytesKey } from "../office/bytes-key";
import { PreviewFailureView } from "../preview-chrome";
import { previewDownloadFailure, previewFailure } from "../preview-failure";
import { usePreviewReadCap } from "../read-cap";
import { useFilePreviewDownload } from "../use-file-preview-download";
import type { OpenDocumentKind } from "./open-document";
import { OpenDocumentViewer } from "./open-document-viewer.web";

interface OpenDocumentReadProps {
  file: PluginFile;
  kind: OpenDocumentKind;
  maxBytes: number;
  onLoadAnyway: () => void;
  attempt: number;
  onRetry: () => void;
  onDownload: () => void;
}

/**
 * The panel body of every OpenDocument kind. The outer component owns the cap and the retry
 * count, so both outlive Try again. The inner one is keyed by the count: Try again unmounts it and
 * its new read opens the file again, after a read error and after a worker error alike. Exported
 * so each OpenDocument panel renders it with its kind and a test can give it a small cap.
 */
export function OpenDocumentPreview({
  file,
  hostId,
  kind,
  cap,
  onDownload,
}: {
  file: PluginFile;
  hostId: string;
  kind: OpenDocumentKind;
  cap: number;
  onDownload: () => void;
}) {
  const readCap = usePreviewReadCap(file, cap, hostId);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  return (
    <OpenDocumentRead
      key={attempt}
      file={file}
      kind={kind}
      maxBytes={readCap.maxBytes}
      onLoadAnyway={readCap.loadAnyway}
      attempt={attempt}
      onRetry={retry}
      onDownload={onDownload}
    />
  );
}

/**
 * The built-in panel of every OpenDocument kind: the download action, the position key that the
 * table of a spreadsheet saves its scroll under, and the shared panel body for the kind.
 */
export function OpenDocumentFilePanel({
  kind,
  file,
  host,
  workspaceId,
  params,
}: BuiltinFilePanelProps & { kind: OpenDocumentKind }) {
  const workspaceRoot = useWorkspaceDirectory(host.id, workspaceId) ?? "";
  const download = useFilePreviewDownload({
    serverId: host.id,
    workspaceId,
    workspaceRoot,
    path: params.path,
    fileName: file.name,
  });
  const positionKey = useMemo(
    () => previewPositionKey(host.id, workspaceId, params.path),
    [host.id, workspaceId, params.path],
  );
  return (
    <PreviewPositionKey.Provider value={positionKey}>
      <OpenDocumentPreview
        file={file}
        hostId={host.id}
        kind={kind}
        cap={previewByteLimit(kind) ?? Infinity}
        onDownload={download}
      />
    </PreviewPositionKey.Provider>
  );
}

function OpenDocumentRead({
  file,
  kind,
  maxBytes,
  onLoadAnyway,
  attempt,
  onRetry,
  onDownload,
}: OpenDocumentReadProps) {
  const read = useFileBytes(file, { maxBytes });
  // Every failure keeps Download: the pane offered it for an OpenDocument file before this preview.
  const downloadButton = useMemo(
    () => <PreviewDownloadButton onPress={onDownload} />,
    [onDownload],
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
    <OpenDocumentViewer
      key={bytesKey(read.bytes)}
      bytes={read.bytes}
      kind={kind}
      name={file.name}
      attempt={attempt}
      onRetry={onRetry}
      failureActions={downloadButton}
    />
  );
}
