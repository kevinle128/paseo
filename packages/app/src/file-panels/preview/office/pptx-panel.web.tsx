import type { PluginFile } from "@getpaseo/plugin/client";
import { useFileBytes } from "@getpaseo/plugin/client";
import { useCallback, useMemo, useState } from "react";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import { FilePanelLoading } from "../../loading";
import type { BuiltinFilePanelProps } from "../../panels";
import { PreviewDownloadButton } from "../download-button";
import { previewByteLimit } from "../limits";
import { PreviewFailureView } from "../preview-chrome";
import { previewDownloadFailure, previewFailure } from "../preview-failure";
import { usePreviewReadCap } from "../read-cap";
import { useFilePreviewDownload } from "../use-file-preview-download";
import { bytesKey } from "./bytes-key";
import { OpenXmlViewer } from "./open-xml-viewer.web";
import { PresentationView } from "./presentation-view.web";

interface PptxReadProps {
  file: PluginFile;
  maxBytes: number;
  onLoadAnyway: () => void;
  attempt: number;
  onRetry: () => void;
  onDownload: () => void;
}

/** PowerPoint: the deck's slides, laid out and painted by the engine in a worker. */
export function PptxFilePanel({ file, host, workspaceId, params }: BuiltinFilePanelProps) {
  const workspaceRoot = useWorkspaceDirectory(host.id, workspaceId) ?? "";
  const download = useFilePreviewDownload({
    serverId: host.id,
    workspaceId,
    workspaceRoot,
    path: params.path,
    fileName: file.name,
  });
  return (
    <PptxPreview
      file={file}
      hostId={host.id}
      cap={previewByteLimit("pptx") ?? Infinity}
      onDownload={download}
    />
  );
}

/**
 * The outer component owns the cap and the retry count, so both outlive Try again. The inner one
 * is keyed by the count: Try again unmounts it and its new read opens the file again, after a
 * read error and after a worker error alike. Exported so a test can give it a small cap.
 */
export function PptxPreview({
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
    <PptxRead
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

function PptxRead({ file, maxBytes, onLoadAnyway, attempt, onRetry, onDownload }: PptxReadProps) {
  const read = useFileBytes(file, { maxBytes });
  // Every failure keeps Download: the pane offered it for a PowerPoint file before this preview existed.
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
    <OpenXmlViewer
      key={bytesKey(read.bytes)}
      bytes={read.bytes}
      kind="pptx"
      Viewer={PresentationView}
      fitToWidth
      attempt={attempt}
      onRetry={onRetry}
      failureActions={downloadButton}
    />
  );
}
