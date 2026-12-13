import { useFileBytes, type PluginFile } from "@getpaseo/plugin/client";
import { useCallback, useMemo, useState } from "react";
import { FilePanelLoading } from "../../loading";
import type { BuiltinFilePanelProps } from "../../panels";
import { PreviewDownloadButton } from "../download-button";
import { previewByteLimit } from "../limits";
import { bytesKey } from "../office/bytes-key";
import { PreviewFailureView } from "../preview-chrome";
import { previewDownloadFailure, previewFailure } from "../preview-failure";
import { usePreviewReadCap } from "../read-cap";
import { ArchiveViewer } from "./archive-viewer.web";
import { useArchiveDownload } from "./use-archive-download";

interface ArchivePreviewProps {
  readonly file: PluginFile;
  readonly hostId: string;
  readonly cap: number;
  readonly onDownload: () => void;
}

/** Archive: the entries of a ZIP, JAR, TAR or gzip file, listed by a worker with no writes to disk. */
export function ArchivePanel(props: BuiltinFilePanelProps) {
  const onDownload = useArchiveDownload(props);
  return (
    <ArchivePreview
      file={props.file}
      hostId={props.host.id}
      cap={previewByteLimit("archive") ?? Infinity}
      onDownload={onDownload}
    />
  );
}

/**
 * The outer component owns the read cap and the retry count, so both outlive Try again. The inner
 * one is keyed by the count: Try again unmounts it and its new read opens the file again, after a
 * read error and after a worker error alike. Exported so a test can give it a small cap.
 */
export function ArchivePreview(props: ArchivePreviewProps) {
  const readCap = usePreviewReadCap(props.file, props.cap, props.hostId);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  return (
    <ArchiveRead
      key={attempt}
      file={props.file}
      maxBytes={readCap.maxBytes}
      onLoadAnyway={readCap.loadAnyway}
      attempt={attempt}
      onRetry={retry}
      onDownload={props.onDownload}
    />
  );
}

function ArchiveRead(props: {
  readonly file: PluginFile;
  readonly maxBytes: number;
  readonly onLoadAnyway: () => void;
  readonly attempt: number;
  readonly onRetry: () => void;
  readonly onDownload: () => void;
}) {
  const { file, maxBytes, onLoadAnyway, attempt, onRetry, onDownload } = props;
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
  // A new file version is a new byte array, so it mounts a viewer with no state of the old one.
  return (
    <ArchiveViewer
      key={bytesKey(read.bytes)}
      bytes={read.bytes}
      name={file.name}
      attempt={attempt}
      onRetry={onRetry}
      download={download}
    />
  );
}
