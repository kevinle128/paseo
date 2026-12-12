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
import { PreviewFailureView } from "../preview-chrome";
import type { PreviewFailure } from "../preview-failure";
import { useFilePreviewDownload } from "../use-file-preview-download";
import { videoReadFailure } from "./read-failure";
import { VideoPlayer } from "./video-player";

const UNPLAYABLE: PreviewFailure = { code: "videoUnplayable", message: "videoUnplayable" };

/**
 * Video: the platform's player for the file, or a message with Try again and Download when the
 * platform cannot play it. The whole file is read before playback; there is no size cap, because
 * media has no read cap in the upstream preview this ports.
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
  const url = useFileUrl(file, { refreshKey: attempt });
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
    return (
      <PreviewFailureView
        failure={videoReadFailure(url.error)}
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
