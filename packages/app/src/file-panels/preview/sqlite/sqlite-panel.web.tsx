import { useFileBytes, type PluginFile } from "@getpaseo/plugin/client";
import { useCallback, useMemo, useState } from "react";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import { FilePanelLoading } from "../../loading";
import type { BuiltinFilePanelProps } from "../../panels";
import { PreviewDownloadButton } from "../download-button";
import { BINARY_PREVIEW_MAX_BYTES } from "../limits";
import { PreviewFailureView } from "../preview-chrome";
import { previewDownloadFailure, previewFailure } from "../preview-failure";
import { usePreviewReadCap } from "../read-cap";
import { useFilePreviewDownload } from "../use-file-preview-download";
import { SqliteViewer } from "./sqlite-viewer.web";

/** SQLite: the tables of the database, read by sql.js in a worker. */
export function SqliteFilePanel({ file, host, workspaceId, params }: BuiltinFilePanelProps) {
  const workspaceRoot = useWorkspaceDirectory(host.id, workspaceId) ?? "";
  const download = useFilePreviewDownload({
    serverId: host.id,
    workspaceId,
    workspaceRoot,
    // The path as the tab opened it; `file.path` is prefixed with the root.
    path: params.path,
    fileName: file.name,
  });
  return (
    <SqliteCappedRead
      file={file}
      hostId={host.id}
      cap={BINARY_PREVIEW_MAX_BYTES}
      onDownload={download}
    />
  );
}

/**
 * The outer component owns the cap and the retry count, so both outlive Try again. The inner one
 * is keyed by the count: Try again unmounts it and its new read opens the file again, after a
 * read error and after a worker error alike. Exported so a test can give it a small cap.
 */
export function SqliteCappedRead({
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
    <SqliteFileRead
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

interface SqliteFileReadProps {
  file: PluginFile;
  maxBytes: number;
  onLoadAnyway: () => void;
  attempt: number;
  onRetry: () => void;
  onDownload: () => void;
}

function SqliteFileRead({
  file,
  maxBytes,
  onLoadAnyway,
  attempt,
  onRetry,
  onDownload,
}: SqliteFileReadProps) {
  const read = useFileBytes(file, { maxBytes });
  // Every failure keeps Download: the pane offered it for a database before this preview existed.
  const download = useMemo(() => <PreviewDownloadButton onPress={onDownload} />, [onDownload]);
  if (read.status === "loading") return <FilePanelLoading />;
  if (read.status === "error") {
    const tooLarge = previewDownloadFailure(read.error);
    return (
      <PreviewFailureView
        failure={previewFailure(read.error, "fileLoadFailed")}
        onLoadAnyway={tooLarge ? onLoadAnyway : undefined}
        onRetry={onRetry}
      >
        {download}
      </PreviewFailureView>
    );
  }
  return (
    <SqliteViewer
      bytes={read.bytes}
      name={file.name}
      attempt={attempt}
      onRetry={onRetry}
      failureActions={download}
    />
  );
}
