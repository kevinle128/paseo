// Ported from t3code (MIT), apps/web/src/components/files/OfficeViewer.tsx @ 5769aab5. See ../LICENSE.t3code
import { useCallback, useEffect, useMemo, useState } from "react";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import { previewEngineUrl } from "@/file-preview/engines/engine-url";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import { FilePanelLoading } from "../../loading";
import { filePanelBasename } from "../../resolve";
import type { TextFilePreviewProps } from "../../source/panel";
import { PagedDocumentView } from "../document/paged-document-view.web";
import type { PagedDocument } from "../document/paged-document";
import { PreviewDownloadButton } from "../download-button";
import { engineFailure } from "../engine-failure";
import { PreviewFailureView } from "../preview-chrome";
import type { PreviewFailure } from "../preview-failure";
import { useFilePreviewDownload } from "../use-file-preview-download";
import { CallAbortedError, WorkerClosedError, createWorkerClient } from "../worker-rpc";
import type { RtfWorkerMethods } from "./rtf-protocol";

type WorkerClient = ReturnType<typeof createWorkerClient<RtfWorkerMethods>>;

type ParsedRtf =
  | { status: "loading" }
  | { status: "ready"; document: PagedDocument }
  | { status: "failed"; failure: PreviewFailure };

/**
 * The document of the file's text. The read cap is on the panel's read (the text file panel reads
 * once for Source and Preview), so this view only parses. Try again remounts the parse with a new
 * attempt number, which gives the worker a fresh URL.
 */
export function RtfPreview({ text, params, workspaceId, host }: TextFilePreviewProps) {
  const [attempt, setAttempt] = useState(0);
  const handleRetry = useCallback(() => setAttempt((value) => value + 1), []);
  const name = filePanelBasename(params.path);
  const workspaceRoot = useWorkspaceDirectory(host.id, workspaceId) ?? "";
  const download = useFilePreviewDownload({
    serverId: host.id,
    workspaceId,
    workspaceRoot,
    path: params.path,
    fileName: name,
  });
  return (
    <RtfDocument
      key={attempt}
      text={text}
      name={name}
      attempt={attempt}
      onRetry={handleRetry}
      onDownload={download}
    />
  );
}

function RtfDocument({
  text,
  name,
  attempt,
  onRetry,
  onDownload,
}: {
  text: string;
  name: string;
  attempt: number;
  onRetry: () => void;
  onDownload: () => void;
}) {
  const bytes = useMemo(() => new TextEncoder().encode(text), [text]);
  const state = useParsedRtf(bytes, attempt);
  if (state.status === "loading") return <FilePanelLoading />;
  if (state.status === "failed") {
    return (
      <PreviewFailureView failure={state.failure} onRetry={onRetry}>
        <PreviewDownloadButton onPress={onDownload} />
      </PreviewFailureView>
    );
  }
  return <PagedDocumentView document={state.document} name={name} sizeBytes={bytes.byteLength} />;
}

/** A worker the browser refuses to construct (a blocked URL, a security error) is a dead engine. */
function startWorker(url: string): Worker {
  try {
    return new Worker(url, { type: "module" });
  } catch (cause) {
    throw new WorkerClosedError(cause instanceof Error ? cause.message : String(cause));
  }
}

/**
 * Parses the bytes in a worker of their own. A new text shows Loading at once, and a late reply
 * for old bytes is never shown. Cleanup drops a pending call and stops the worker.
 */
function useParsedRtf(bytes: Uint8Array, attempt: number): ParsedRtf {
  const [result, setResult] = useState<{
    bytes: Uint8Array;
    value: Exclude<ParsedRtf, { status: "loading" }>;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let client: WorkerClient | null = null;
    void (async () => {
      try {
        const engines = await ensurePreviewEngines();
        if (controller.signal.aborted) return;
        const worker = startWorker(previewEngineUrl(engines.urls.rtfWorker, attempt));
        client = createWorkerClient<RtfWorkerMethods>(worker);
        // The memo keeps `bytes`; the worker gets its own copy to take over.
        const copy = bytes.slice();
        const document = await client.call(
          "open",
          { bytes: copy.buffer },
          { transfer: [copy.buffer], signal: controller.signal },
        );
        if (!controller.signal.aborted) setResult({ bytes, value: { status: "ready", document } });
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
