// Ported from t3code (MIT), apps/web/src/components/files/OfficeViewer.tsx @ 5769aab5. See ../LICENSE.t3code
import { useCallback, useEffect, useMemo, useState } from "react";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import { previewEngineUrl } from "@/file-preview/engines/engine-url";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import { FilePanelLoading } from "../../loading";
import { filePanelBasename } from "../../resolve";
import type { TextFilePreviewProps } from "../../source/panel";
import { PreviewDownloadButton } from "../download-button";
import { engineFailure } from "../engine-failure";
import { PreviewPositionKey, previewPositionKey } from "../large-text/position-memory";
import { PreviewFailureView } from "../preview-chrome";
import type { PreviewFailure } from "../preview-failure";
import { startWorker } from "../start-worker.web";
import { useFilePreviewDownload } from "../use-file-preview-download";
import { CallAbortedError, createWorkerClient } from "../worker-rpc";
import type { Notebook, NotebookWorkerMethods } from "./notebook-protocol";
import { NotebookView } from "./notebook-view.web";

type WorkerClient = ReturnType<typeof createWorkerClient<NotebookWorkerMethods>>;

type ParsedNotebook =
  | { status: "loading" }
  | { status: "ready"; notebook: Notebook }
  | { status: "failed"; failure: PreviewFailure };

/**
 * The notebook of the file's text. The read cap is on the panel's read (the text file panel reads
 * once for Source and Preview), so this view only parses. Try again remounts the parse with a new
 * attempt number, which gives the worker a fresh URL.
 */
export function NotebookPreview({ text, params, workspaceId, host }: TextFilePreviewProps) {
  const [attempt, setAttempt] = useState(0);
  const handleRetry = useCallback(() => setAttempt((value) => value + 1), []);
  const workspaceRoot = useWorkspaceDirectory(host.id, workspaceId) ?? "";
  const download = useFilePreviewDownload({
    serverId: host.id,
    workspaceId,
    workspaceRoot,
    path: params.path,
    fileName: filePanelBasename(params.path),
  });
  const positionKey = useMemo(
    () => previewPositionKey(host.id, workspaceId, params.path),
    [host.id, workspaceId, params.path],
  );
  return (
    <PreviewPositionKey.Provider value={positionKey}>
      <NotebookBody
        key={attempt}
        text={text}
        attempt={attempt}
        onRetry={handleRetry}
        onDownload={download}
      />
    </PreviewPositionKey.Provider>
  );
}

function NotebookBody({
  text,
  attempt,
  onRetry,
  onDownload,
}: {
  text: string;
  attempt: number;
  onRetry: () => void;
  onDownload: () => void;
}) {
  const bytes = useMemo(() => new TextEncoder().encode(text), [text]);
  const state = useParsedNotebook(bytes, attempt);
  if (state.status === "loading") return <FilePanelLoading />;
  if (state.status === "failed") {
    return (
      <PreviewFailureView failure={state.failure} onRetry={onRetry}>
        <PreviewDownloadButton onPress={onDownload} />
      </PreviewFailureView>
    );
  }
  return <NotebookView notebook={state.notebook} sizeBytes={bytes.byteLength} />;
}

/**
 * Parses the bytes in a worker of their own. A new text shows Loading at once, and a late reply
 * for old bytes is never shown. Cleanup drops a pending call and stops the worker.
 */
function useParsedNotebook(bytes: Uint8Array, attempt: number): ParsedNotebook {
  const [result, setResult] = useState<{
    bytes: Uint8Array;
    value: Exclude<ParsedNotebook, { status: "loading" }>;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let client: WorkerClient | null = null;
    void (async () => {
      try {
        const engines = await ensurePreviewEngines();
        if (controller.signal.aborted) return;
        const worker = startWorker(previewEngineUrl(engines.urls.notebookWorker, attempt));
        client = createWorkerClient<NotebookWorkerMethods>(worker);
        // The memo keeps `bytes`; the worker gets its own copy to take over.
        const copy = bytes.slice();
        const notebook = await client.call(
          "open",
          { bytes: copy.buffer },
          { transfer: [copy.buffer], signal: controller.signal },
        );
        if (!controller.signal.aborted) setResult({ bytes, value: { status: "ready", notebook } });
      } catch (cause) {
        if (controller.signal.aborted || cause instanceof CallAbortedError) return;
        setResult({ bytes, value: { status: "failed", failure: engineFailure(cause) } });
      } finally {
        client?.close();
      }
    })();
    return () => {
      controller.abort();
      client?.close();
    };
  }, [bytes, attempt]);
  if (result?.bytes !== bytes) return { status: "loading" };
  return result.value;
}
