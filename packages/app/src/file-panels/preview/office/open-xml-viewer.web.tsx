// Ported from t3code (MIT), apps/web/src/components/files/OpenXmlOfficeViewer.tsx @ 5769aab5. See ../LICENSE.t3code
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { previewEngineUrl } from "@/file-preview/engines/engine-url";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import { useStableEvent } from "@/hooks/use-stable-event";
import { FilePanelLoading } from "../../loading";
import { engineFailure } from "../engine-failure";
import { PreviewFailureView, PreviewNotice, PreviewPasswordPrompt } from "../preview-chrome";
import { PreviewError, type PreviewFailure } from "../preview-failure";
import { startWorker } from "../start-worker.web";
import type {
  OfficePrepareRequest,
  OfficePrepareResult,
  OpenXmlKind,
  WorkbookView,
} from "./office-prepare-protocol";

/** How long preparing a document may take, and again after each password, in milliseconds. */
const PREPARE_TIMEOUT_MS = 30_000;

type PreparedOffice = Extract<OfficePrepareResult, { type: "prepared" }>;

export interface OfficeDocumentViewerProps {
  readonly bytes: ArrayBuffer;
  /**
   * The workbook view from the prepare worker; set only for xlsx. A viewer whose format needs a
   * view must treat `undefined` as a failure and call `onError` (xlsx: `new PreviewError("previewFailed")`).
   * docx and pptx ignore it.
   */
  readonly view: WorkbookView | undefined;
  readonly onDetails: (text: string) => void;
  readonly onError: (cause: unknown) => void;
  readonly attempt: number;
}

export interface OpenXmlViewerProps {
  /** Ready bytes from the bounded read. */
  readonly bytes: Uint8Array;
  readonly kind: OpenXmlKind;
  readonly Viewer: ComponentType<OfficeDocumentViewerProps>;
  /** Shown after the page count: "Fit to width" for docx and pptx, nothing for xlsx. */
  readonly fitToWidth: boolean;
  /** Try again count from the panel; every worker URL goes through `previewEngineUrl(url, attempt)`. */
  readonly attempt: number;
  readonly onRetry: () => void;
  /** Shown under every failure of the shell: the Download button of the panel. */
  readonly failureActions: ReactNode;
}

/**
 * Prepares one byte array in a worker (bounds the archive, opens an encrypted container) and shows
 * it with `Viewer`. It holds one document for its life: the caller mounts a new one, keyed by the
 * bytes, for each new byte array.
 */
export function OpenXmlViewer(props: OpenXmlViewerProps) {
  const { bytes, kind, attempt } = props;
  const { t } = useTranslation();
  const [incorrectPassword, setIncorrectPassword] = useState<boolean | null>(null);
  const [error, setError] = useState<PreviewFailure | null>(null);
  const [prepared, setPrepared] = useState<PreparedOffice>();
  const submitPassword = useRef<((password: string) => void) | null>(null);
  const [details, setDetails] = useState("");
  // One identity for the life of the mount: the viewer lists it in its effect dependencies, so a
  // new one on each render would restart its worker.
  const fail = useStableEvent((cause: unknown) => setError(engineFailure(cause)));
  // Own the preparation worker and its timeout for these bytes and release them on cleanup.
  useEffect(() => {
    const controller = new AbortController();
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      controller.abort();
      clearTimeout(timer);
      worker?.terminate();
    };
    const failure = (cause: unknown) => {
      if (!controller.signal.aborted) fail(cause);
      stop();
    };
    const startTimeout = () =>
      setTimeout(() => failure(new PreviewError("timeout")), PREPARE_TIMEOUT_MS);
    const start = async () => {
      const engines = await ensurePreviewEngines();
      // A cleanup that runs while the engines load stops a worker that would start late.
      if (controller.signal.aborted) return;
      const opened = startWorker(previewEngineUrl(engines.urls.officePrepareWorker, attempt));
      worker = opened;
      timer = startTimeout();
      submitPassword.current = (password) => {
        timer = startTimeout();
        opened.postMessage({ type: "unlock", password } satisfies OfficePrepareRequest, []);
      };
      opened.addEventListener("error", () => failure(new PreviewError("engineStopped")));
      opened.addEventListener("messageerror", () => failure(new PreviewError("engineUnreadable")));
      opened.addEventListener("message", (event: MessageEvent<OfficePrepareResult>) => {
        if (controller.signal.aborted) return;
        clearTimeout(timer);
        const result = event.data;
        if (result.type === "password") {
          setIncorrectPassword(result.incorrect);
        } else if (result.type === "error") {
          const { type: _type, ...reported } = result;
          setError(reported);
          stop();
        } else {
          setPrepared(result);
          opened.terminate();
        }
      });
      // The bounded read keeps its own buffer; the worker takes a copy.
      const copy = bytes.slice();
      opened.postMessage(
        { type: "open", kind, bytes: copy.buffer } satisfies OfficePrepareRequest,
        [copy.buffer],
      );
    };
    start().catch((cause: unknown) => {
      if (!controller.signal.aborted) failure(cause);
    });
    return () => {
      submitPassword.current = null;
      stop();
    };
  }, [bytes, kind, attempt, fail]);

  if (error) {
    return (
      <PreviewFailureView failure={error} onRetry={props.onRetry}>
        <Text style={styles.hint}>{t("panels.file.office.openElsewhere")}</Text>
        {props.failureActions}
      </PreviewFailureView>
    );
  }
  if (incorrectPassword !== null) {
    return (
      <PreviewPasswordPrompt
        incorrect={incorrectPassword}
        // oxlint-disable-next-line react-perf/jsx-no-new-function-as-prop -- the password prompt submits through a closure over the prepared archive
        onSubmit={(password) => {
          setIncorrectPassword(null);
          submitPassword.current?.(password);
        }}
      />
    );
  }
  if (!prepared) return <FilePanelLoading />;
  const { Viewer } = props;
  return (
    <View style={styles.content}>
      {details ? (
        <Text style={styles.details} accessibilityLiveRegion="polite">
          {props.fitToWidth ? `${details} · ${t("panels.file.office.fitToWidth")}` : details}
        </Text>
      ) : null}
      {prepared.truncated ? (
        <PreviewNotice>{t("panels.file.office.previewLimited")}</PreviewNotice>
      ) : null}
      <View style={styles.viewer}>
        <Viewer
          bytes={prepared.bytes}
          view={prepared.view}
          onDetails={setDetails}
          onError={fail}
          attempt={attempt}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { flex: 1, minHeight: 0 },
  viewer: { flex: 1, minHeight: 0 },
  details: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  hint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
  },
}));
