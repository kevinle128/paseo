import type { PluginFile } from "@getpaseo/plugin/client";
import { useFileBytes } from "@getpaseo/plugin/client";
import { useCallback, useMemo, useState } from "react";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import { FilePanelLoading } from "../../loading";
import type { BuiltinFilePanelProps } from "../../panels";
import { PreviewDownloadButton } from "../download-button";
import { previewByteLimit } from "../limits";
import { bytesKey } from "../office/bytes-key";
import { PreviewFailureView } from "../preview-chrome";
import { previewDownloadFailure, previewFailure } from "../preview-failure";
import { usePreviewReadCap } from "../read-cap";
import { useFilePreviewDownload } from "../use-file-preview-download";
import { EpubReader } from "./epub-reader";

/** An EPUB book: a reader with chapters, zoom and narration. */
export function EpubFilePanel({ file, host, workspaceId, params }: BuiltinFilePanelProps) {
  const workspaceRoot = useWorkspaceDirectory(host.id, workspaceId) ?? "";
  const download = useFilePreviewDownload({
    serverId: host.id,
    workspaceId,
    workspaceRoot,
    path: params.path,
    fileName: file.name,
  });
  return (
    <EpubPreview
      file={file}
      hostId={host.id}
      cap={previewByteLimit("epub") ?? Infinity}
      download={download}
    />
  );
}

/**
 * The outer component owns the cap and the retry count, so both outlive Try again. The inner one is
 * keyed by the count: Try again unmounts it and its new read opens the file again. Exported so a
 * test can give it a small cap.
 */
export function EpubPreview({
  file,
  hostId,
  cap,
  download,
}: {
  file: PluginFile;
  hostId: string;
  cap: number;
  download: () => void;
}) {
  const readCap = usePreviewReadCap(file, cap, hostId);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  return (
    <EpubRead
      key={attempt}
      file={file}
      maxBytes={readCap.maxBytes}
      onLoadAnyway={readCap.loadAnyway}
      attempt={attempt}
      onRetry={retry}
      download={download}
    />
  );
}

function EpubRead(props: {
  file: PluginFile;
  maxBytes: number;
  onLoadAnyway: () => void;
  attempt: number;
  onRetry: () => void;
  download: () => void;
}) {
  const read = useFileBytes(props.file, { maxBytes: props.maxBytes });
  // Every failure keeps Download: the pane offered it for an EPUB file before this preview.
  const downloadButton = useMemo(
    () => <PreviewDownloadButton onPress={props.download} />,
    [props.download],
  );
  if (read.status === "loading") return <FilePanelLoading />;
  if (read.status === "error") {
    const tooLarge = previewDownloadFailure(read.error);
    return (
      <PreviewFailureView
        failure={previewFailure(read.error, "fileLoadFailed")}
        onLoadAnyway={tooLarge ? props.onLoadAnyway : undefined}
        onRetry={props.onRetry}
      >
        {downloadButton}
      </PreviewFailureView>
    );
  }
  // A new file version is a new byte array, so it mounts a reader with no state of the old one.
  return (
    <EpubReader
      key={bytesKey(read.bytes)}
      bytes={read.bytes}
      name={props.file.name}
      attempt={props.attempt}
      onRetry={props.onRetry}
      download={props.download}
    />
  );
}
