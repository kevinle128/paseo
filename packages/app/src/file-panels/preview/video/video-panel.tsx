// Ported from t3code (MIT), apps/web/src/components/files/FilePreviewPanel.tsx and apps/mobile/src/features/files/WorkspaceFileVideoPreview.tsx @ 5769aab5. See ../LICENSE.t3code
import { useFileUrl } from "@getpaseo/plugin/client";
import Download from "lucide-react-native/icons/download";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import { FilePanelLoading } from "../../loading";
import type { BuiltinFilePanelProps } from "../../panels";
import { MEDIA_PREVIEW_MAX_BYTES } from "../limits";
import { PreviewFailureView } from "../preview-chrome";
import { previewDownloadFailure, previewFailure, type PreviewFailure } from "../preview-failure";
import { usePreviewReadCap } from "../read-cap";
import { useFilePreviewDownload } from "../use-file-preview-download";
import { videoReadFailure } from "./read-failure";
import { VideoPlayer } from "./video-player";

const UNPLAYABLE: PreviewFailure = { code: "videoUnplayable", message: "videoUnplayable" };

/**
 * Video: the platform's player for the file, or a message with Try again and Download when the
 * platform cannot play it. The whole file is read before playback, so a file past
 * `MEDIA_PREVIEW_MAX_BYTES` asks for Load anyway first.
 */
export function VideoPanel({ file, host, workspaceId, params }: BuiltinFilePanelProps) {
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
  const cap = usePreviewReadCap(file, MEDIA_PREVIEW_MAX_BYTES, host.id, {
    appliesLocally: true,
  });
  const url = useFileUrl(file, { refreshKey: attempt, maxBytes: cap.maxBytes });
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const panelActive = useRetainedPanelActive();
  // A retry reads the file again and makes a new URL.
  const retry = useCallback(() => {
    setFailedUrl(null);
    setAttempt((value) => value + 1);
  }, []);

  const downloadButton = (
    <Button variant="outline" size="sm" leftIcon={Download} onPress={download}>
      {t("workspace.fileActions.download")}
    </Button>
  );

  if (url.status === "loading") return <FilePanelLoading />;
  if (url.status === "error") {
    const tooLarge = previewDownloadFailure(url.error);
    return (
      <PreviewFailureView
        failure={
          tooLarge ? previewFailure(tooLarge, "fileLoadFailed") : videoReadFailure(url.error)
        }
        onLoadAnyway={tooLarge ? cap.loadAnyway : undefined}
        onRetry={retry}
        testID="video-file-preview-failure"
      >
        {downloadButton}
      </PreviewFailureView>
    );
  }
  if (failedUrl === url.url) {
    return (
      <PreviewFailureView
        failure={UNPLAYABLE}
        onRetry={retry}
        testID="video-file-preview-unplayable"
      >
        {downloadButton}
      </PreviewFailureView>
    );
  }
  return (
    <View style={styles.container}>
      <VideoPlayer
        uri={url.url}
        label={file.name}
        panelActive={panelActive}
        onError={setFailedUrl}
        testID="video-file-preview"
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    minHeight: 0,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[4],
  },
}));
