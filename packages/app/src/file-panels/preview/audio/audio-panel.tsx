import { useFileUrl } from "@getpaseo/plugin/client";
import Download from "lucide-react-native/icons/download";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import type { BuiltinFilePanelProps } from "../../panels";
import { FilePanelLoading } from "../../loading";
import { MEDIA_PREVIEW_MAX_BYTES } from "../limits";
import { PreviewFailureView } from "../preview-chrome";
import { previewDownloadFailure, previewFailure, type PreviewFailure } from "../preview-failure";
import { usePreviewReadCap } from "../read-cap";
import { useFilePreviewDownload } from "../use-file-preview-download";
import { readFailure } from "./audio-model";
import { AudioPlayer, canPlayAudio } from "./audio-player";

const UNSUPPORTED: PreviewFailure = { code: "audioUnsupported", message: "audioUnsupported" };
const LOAD_FAILED: PreviewFailure = { code: "audioLoadFailed", message: "audioLoadFailed" };

/** Audio: the platform's player for the file, or a message with Download when it cannot play. */
export function AudioPanel({ file, host, workspaceId, params }: BuiltinFilePanelProps) {
  const workspaceRoot = useWorkspaceDirectory(host.id, workspaceId) ?? "";
  const download = useFilePreviewDownload({
    serverId: host.id,
    workspaceId,
    workspaceRoot,
    path: params.path,
    fileName: file.name,
  });
  const playable = useMemo(() => canPlayAudio(file), [file]);
  if (!playable) {
    return (
      <PreviewFailureView failure={UNSUPPORTED} testID="audio-file-preview-unsupported">
        <DownloadButton onPress={download} />
      </PreviewFailureView>
    );
  }
  return <AudioFileView file={file} hostId={host.id} download={download} />;
}

function DownloadButton({ onPress }: { onPress: () => void }) {
  const { t } = useTranslation();
  return (
    <Button variant="outline" size="sm" leftIcon={Download} onPress={onPress}>
      {t("workspace.fileActions.download")}
    </Button>
  );
}

function AudioFileView({
  file,
  hostId,
  download,
}: {
  file: BuiltinFilePanelProps["file"];
  hostId: string;
  download: () => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const cap = usePreviewReadCap(file, MEDIA_PREVIEW_MAX_BYTES, hostId, {
    appliesLocally: true,
  });
  const panelActive = useRetainedPanelActive();
  const url = useFileUrl(file, { refreshKey: attempt, maxBytes: cap.maxBytes });
  // A retry reads the file again and makes a new URL.
  const retry = useCallback(() => {
    setFailedUrl(null);
    setAttempt((value) => value + 1);
  }, []);
  const readyUrl = url.status === "ready" ? url.url : null;
  const handleError = useCallback(() => setFailedUrl(readyUrl), [readyUrl]);
  if (url.status === "loading") return <FilePanelLoading />;
  if (url.status === "error") {
    const tooLarge = previewDownloadFailure(url.error);
    return (
      <PreviewFailureView
        failure={tooLarge ? previewFailure(tooLarge, "audioLoadFailed") : readFailure(url.error)}
        onLoadAnyway={tooLarge ? cap.loadAnyway : undefined}
        onRetry={retry}
        testID="audio-file-preview-failure"
      >
        <DownloadButton onPress={download} />
      </PreviewFailureView>
    );
  }
  if (failedUrl === url.url) {
    return (
      <PreviewFailureView failure={LOAD_FAILED} onRetry={retry} testID="audio-file-preview-failure">
        <DownloadButton onPress={download} />
      </PreviewFailureView>
    );
  }
  return <AudioPlayer src={url.url} name={file.name} onError={handleError} active={panelActive} />;
}
