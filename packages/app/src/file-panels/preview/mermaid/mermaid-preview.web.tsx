// Ported from t3code (MIT), apps/web/src/components/files/MermaidViewer.tsx and apps/web/src/components/files/FilePreviewPanel.tsx @ 5769aab5. See ../LICENSE.t3code
import Download from "lucide-react-native/icons/download";
import Maximize2 from "lucide-react-native/icons/maximize-2";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { MermaidFullscreenViewer } from "@/components/markdown/fence/mermaid/fullscreen-viewer.web";
import {
  MermaidIframeRuntime,
  type MermaidRenderedMessage,
} from "@/components/markdown/fence/mermaid/iframe-runtime.web";
import { useMermaidRenderModel } from "@/components/markdown/fence/mermaid/use-render-model";
import { Button } from "@/components/ui/button";
import { ZoomableViewport } from "@/components/zoomable-viewport";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import { SPACING, type Theme } from "@/styles/theme";
import { FilePanelLoading } from "../../loading";
import type { TextFilePreviewProps } from "../../source/panel";
import { PreviewFailureView, PreviewNotice } from "../preview-chrome";
import type { PreviewFailure } from "../preview-failure";
import { useFilePreviewDownload } from "../use-file-preview-download";
import { isRefusedMermaidFile } from "./file-guard";
import { limitMermaidPreviewText } from "./limit-text";

/**
 * Mermaid swaps a source longer than this for a placeholder diagram and reports success. Mermaid
 * measures after it strips comments and front matter; this check measures the raw text, so it
 * refuses some sources that Mermaid would render.
 */
const MERMAID_MAX_TEXT_LENGTH = 50_000;
const TOO_LONG: PreviewFailure = { code: "diagramTooLong", message: "diagramTooLong" };
const RENDER_FAILED: PreviewFailure = {
  code: "diagramRenderFailed",
  message: "diagramRenderFailed",
};
const MEASURING_SIZE = { width: 240, height: 240 };
const VIEWER_FIT = { padding: SPACING[6] };

const mapColorScheme = (theme: Theme) => ({ colorScheme: theme.colorScheme });

/**
 * Mermaid: the diagram in Paseo's sandboxed runtime, with t3code's file guard and 1 MiB limit in
 * front of it. Every failure view offers Download; Source keeps the whole text.
 */
export function MermaidFilePreview({
  text: fileText,
  params,
  workspaceId,
  host,
}: TextFilePreviewProps) {
  const { t, i18n } = useTranslation();
  const workspaceRoot = useWorkspaceDirectory(host.id, workspaceId) ?? "";
  const download = useFilePreviewDownload({
    serverId: host.id,
    workspaceId,
    workspaceRoot,
    path: params.path,
    fileName: params.path.split(/[\\/]/).pop() ?? params.path,
  });
  const limited = useMemo(() => limitMermaidPreviewText(fileText), [fileText]);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const text = limited.text;
  const refused = useMemo(() => isRefusedMermaidFile(text), [text]);
  let body: ReactNode;
  if (text.length > MERMAID_MAX_TEXT_LENGTH) {
    body = (
      <PreviewFailureView failure={TOO_LONG} testID="mermaid-file-too-long">
        <DownloadButton onPress={download} />
      </PreviewFailureView>
    );
  } else if (refused) {
    body = <MermaidRefusal onDownload={download} />;
  } else {
    body = (
      <ThemedMermaidFileDiagram
        key={attempt}
        source={text}
        onRetry={retry}
        onDownload={download}
        uniProps={mapColorScheme}
      />
    );
  }
  return (
    <View style={styles.column}>
      {limited.truncated ? (
        <View testID="mermaid-file-limited">
          <PreviewNotice>
            {t("panels.file.preview.mermaid.limited", {
              size: new Intl.NumberFormat(i18n.language).format(limited.byteLength),
            })}
          </PreviewNotice>
        </View>
      ) : null}
      {body}
    </View>
  );
}

function DownloadButton({ onPress }: { onPress: () => void }) {
  const { t } = useTranslation();
  return (
    <Button variant="outline" size="sm" leftIcon={Download} onPress={onPress}>
      {t("workspace.fileActions.download")}
    </Button>
  );
}

function MermaidRefusal({ onDownload }: { onDownload: () => void }) {
  const { t } = useTranslation();
  const message = t("panels.file.preview.mermaid.refused");
  const failure = useMemo(() => ({ message }), [message]);
  return (
    <PreviewFailureView failure={failure} testID="mermaid-file-refused">
      <DownloadButton onPress={onDownload} />
    </PreviewFailureView>
  );
}

interface MermaidFileDiagramProps {
  source: string;
  onRetry: () => void;
  onDownload: () => void;
  colorScheme?: "light" | "dark";
}

function MermaidFileDiagram({
  source,
  onRetry,
  onDownload,
  colorScheme = "dark",
}: MermaidFileDiagramProps) {
  const { t } = useTranslation();
  const { state, request, rendered, renderFailed } = useMermaidRenderModel({
    source,
    phase: "complete",
    colorScheme,
  });
  // The revision the frame last drew. A cached result can make `state.visible` non-null before the
  // frame has drawn anything (after a failure or a Try again remount the frame is empty), so Loading
  // covers the panel until the frame reports the current revision. During an edit or a theme switch
  // this also covers the old diagram, which the frame keeps until the new one renders.
  const [renderedRevision, setRenderedRevision] = useState<number | null>(null);
  const handleRendered = useCallback(
    (message: MermaidRenderedMessage) => {
      setRenderedRevision(message.revision);
      rendered({
        revision: message.revision,
        source: message.source,
        colorScheme: message.colorScheme,
        dimensions: { height: message.height, width: message.width },
      });
    },
    [rendered],
  );
  const [fullscreen, setFullscreen] = useState(false);
  const openFullscreen = useCallback(() => setFullscreen(true), []);
  const closeFullscreen = useCallback(() => setFullscreen(false), []);
  const visible = state.visible;
  const actions = useMemo(
    () => [
      {
        icon: Maximize2,
        label: t("message.diagram.fullscreen"),
        onPress: openFullscreen,
        testID: "mermaid-file-fullscreen",
      },
    ],
    [openFullscreen, t],
  );
  const contentSize = useMemo(
    () => (visible ? { width: visible.width, height: visible.height } : MEASURING_SIZE),
    [visible],
  );

  if (state.status === "rejected") return <MermaidRefusal onDownload={onDownload} />;
  if (state.status === "failed") {
    return (
      <PreviewFailureView failure={RENDER_FAILED} onRetry={onRetry} testID="mermaid-file-failure">
        <DownloadButton onPress={onDownload} />
      </PreviewFailureView>
    );
  }
  const canShowDiagram = visible !== null && renderedRevision === state.revision;
  return (
    <View style={styles.root} testID="mermaid-file-preview">
      <ZoomableViewport
        accessibilityLabel={t("message.diagram.diagram")}
        actions={actions}
        contentSize={contentSize}
        fit={VIEWER_FIT}
        style={styles.viewport}
        testID="mermaid-file-viewport"
        wheelActivation="always"
      >
        <MermaidIframeRuntime
          request={request}
          onRendered={handleRendered}
          onRenderFailed={renderFailed}
        />
      </ZoomableViewport>
      {canShowDiagram ? null : <FilePanelLoading />}
      {fullscreen && visible ? (
        <MermaidFullscreenViewer
          source={visible.source}
          colorScheme={visible.colorScheme}
          onClose={closeFullscreen}
        />
      ) : null}
    </View>
  );
}

const ThemedMermaidFileDiagram = withUnistyles(MermaidFileDiagram);

const styles = StyleSheet.create({
  column: { flex: 1, minHeight: 0 },
  root: { flex: 1, minHeight: 0 },
  viewport: { flex: 1 },
});
