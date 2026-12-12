import { useFileBytes } from "@getpaseo/plugin/client";
import Download from "lucide-react-native/icons/download";
import { useCallback, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import { FilePanelLoading } from "../../loading";
import type { BuiltinFilePanelProps } from "../../panels";
import { PreviewFailureView } from "../preview-chrome";
import { FONT_PREVIEW_MAX_BYTES } from "../limits";
import { previewDownloadFailure, previewFailure } from "../preview-failure";
import { usePreviewReadCap } from "../read-cap";
import { useFilePreviewDownload } from "../use-file-preview-download";
import { FONT_SPECIMEN_SUPPORTED, FontSpecimen } from "./font-specimen";

/**
 * Font: a sandboxed specimen on web and desktop. iOS, Android and GPUI cannot check or show a
 * font, so they offer Download and read no bytes.
 */
export function FontPanel({
  file,
  host,
  workspaceId,
  params,
}: BuiltinFilePanelProps): ReactElement {
  const { t } = useTranslation();
  const workspaceRoot = useWorkspaceDirectory(host.id, workspaceId) ?? "";
  const download = useFilePreviewDownload({
    serverId: host.id,
    workspaceId,
    workspaceRoot,
    path: params.path,
    fileName: file.name,
  });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const downloadButton = useMemo(
    () => (
      <Button
        variant="outline"
        size="sm"
        leftIcon={Download}
        onPress={download}
        testID="font-file-preview-download"
      >
        {t("workspace.fileActions.download")}
      </Button>
    ),
    [download, t],
  );
  const unsupported = useMemo(
    () => ({
      message: t("panels.file.documentUnsupported", { type: file.extension.toUpperCase() }),
    }),
    [t, file.extension],
  );
  if (!FONT_SPECIMEN_SUPPORTED) {
    return (
      <PreviewFailureView failure={unsupported} testID="font-file-preview-unsupported">
        {downloadButton}
      </PreviewFailureView>
    );
  }
  return (
    <FontFileView
      key={attempt}
      file={file}
      hostId={host.id}
      download={downloadButton}
      onRetry={retry}
    />
  );
}

function FontFileView({
  file,
  hostId,
  download,
  onRetry,
}: {
  file: BuiltinFilePanelProps["file"];
  hostId: string;
  download: ReactNode;
  onRetry: () => void;
}): ReactElement {
  const cap = usePreviewReadCap(file, FONT_PREVIEW_MAX_BYTES, hostId);
  const read = useFileBytes(file, { maxBytes: cap.maxBytes });
  if (read.status === "loading") return <FilePanelLoading />;
  if (read.status === "error") {
    const tooLarge = previewDownloadFailure(read.error);
    return (
      <PreviewFailureView
        failure={previewFailure(read.error, "fileLoadFailed")}
        onLoadAnyway={tooLarge ? cap.loadAnyway : undefined}
        onRetry={onRetry}
        testID="font-file-preview-failure"
      >
        {download}
      </PreviewFailureView>
    );
  }
  return <FontSpecimen bytes={read.bytes} name={file.name} download={download} onRetry={onRetry} />;
}
