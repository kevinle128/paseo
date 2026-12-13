import type { PluginFile } from "@getpaseo/plugin/client";
import { useFileBytes } from "@getpaseo/plugin/client";
import { useCallback, useMemo, useState } from "react";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import { FilePanelLoading } from "../../loading";
import type { BuiltinFilePanelProps } from "../../panels";
import { PreviewDownloadButton } from "../download-button";
import { previewPositionKey } from "../large-text/position-memory";
import { bytesKey } from "../office/bytes-key";
import { previewByteLimit } from "../limits";
import { PreviewFailureView } from "../preview-chrome";
import { previewDownloadFailure, previewFailure } from "../preview-failure";
import { usePreviewReadCap } from "../read-cap";
import { useFilePreviewDownload } from "../use-file-preview-download";
import { PdfViewer } from "./pdf-viewer.web";

/** The built-in panel. Only this part reads app state. */
export function PdfFilePanel({ file, host, workspaceId, params }: BuiltinFilePanelProps) {
  const workspaceRoot = useWorkspaceDirectory(host.id, workspaceId) ?? "";
  const download = useFilePreviewDownload({
    serverId: host.id,
    workspaceId,
    workspaceRoot,
    path: params.path,
    fileName: file.name,
  });
  return (
    <PdfPreview
      file={file}
      hostId={host.id}
      cap={previewByteLimit("pdf") ?? Infinity}
      positionKey={previewPositionKey(host.id, workspaceId, params.path)}
      onDownload={download}
    />
  );
}

/**
 * Owns the cap and the Try again count, so both outlive Try again. The inner component is keyed by
 * the count: Try again unmounts it, which reads the file again and makes a new worker URL.
 * Exported so a browser test can give it a small cap.
 */
export function PdfPreview({
  file,
  hostId,
  cap,
  positionKey,
  onDownload,
}: {
  file: PluginFile;
  hostId: string;
  cap: number;
  positionKey: string;
  onDownload: () => void;
}) {
  const readCap = usePreviewReadCap(file, cap, hostId);
  const [attempt, setAttempt] = useState(0);
  const onRetry = useCallback(() => setAttempt((count) => count + 1), []);
  return (
    <PdfRead
      key={attempt}
      file={file}
      maxBytes={readCap.maxBytes}
      onLoadAnyway={readCap.loadAnyway}
      positionKey={positionKey}
      attempt={attempt}
      onRetry={onRetry}
      onDownload={onDownload}
    />
  );
}

function PdfRead({
  file,
  maxBytes,
  onLoadAnyway,
  positionKey,
  attempt,
  onRetry,
  onDownload,
}: {
  file: PluginFile;
  maxBytes: number;
  onLoadAnyway: () => void;
  positionKey: string;
  attempt: number;
  onRetry: () => void;
  onDownload: () => void;
}) {
  const read = useFileBytes(file, { maxBytes });
  // Every failure keeps Download: the pane offered it for a PDF before this preview existed.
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
    <PdfViewer
      key={bytesKey(read.bytes)}
      bytes={read.bytes}
      title={file.name}
      positionKey={positionKey}
      attempt={attempt}
      onRetry={onRetry}
      failureActions={downloadButton}
    />
  );
}
