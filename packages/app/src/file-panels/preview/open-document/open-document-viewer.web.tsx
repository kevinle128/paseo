// Ported from t3code (MIT), apps/web/src/components/files/OfficeViewer.tsx (ExtendedOfficeViewer, document path) @ 5769aab5. See ../LICENSE.t3code
import { useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { previewEngineUrl } from "@/file-preview/engines/engine-url";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import { FilePanelLoading } from "../../loading";
import type { PagedDocument } from "../document/paged-document";
import { PagedDocumentView } from "../document/paged-document-view.web";
import { engineFailure } from "../engine-failure";
import { PreviewFailureView, PreviewPasswordPrompt } from "../preview-chrome";
import { PreviewError, type PreviewFailure } from "../preview-failure";
import { startWorker } from "../start-worker.web";
import type { OpenDocumentKind } from "./open-document";
import type { OpenDocumentRequest, OpenDocumentResult } from "./open-document-protocol";

/** How long the worker may take to open a document, and again after each password, in milliseconds. */
const OPEN_TIMEOUT_MS = 30_000;

export interface OpenDocumentViewerProps {
  /** Ready bytes from the bounded read. The viewer posts a copy, so the read keeps its own buffer. */
  readonly bytes: Uint8Array;
  readonly kind: OpenDocumentKind;
  /** The file name; the frame title is "<name>: <page title>". */
  readonly name: string;
  /** Try again count from the panel; the worker URL goes through `previewEngineUrl(url, attempt)`. */
  readonly attempt: number;
  readonly onRetry: () => void;
  /** Shown under every failure: the Download button of the panel. */
  readonly failureActions: ReactNode;
}

/**
 * Opens one byte array in a worker (zip bounds, decryption, rendering) and shows the pages. The
 * caller mounts a new viewer, keyed by the bytes, for each new byte array.
 */
export function OpenDocumentViewer(props: OpenDocumentViewerProps): ReactElement {
  const { bytes, kind, attempt } = props;
  const [error, setError] = useState<PreviewFailure | null>(null);
  const [incorrectPassword, setIncorrectPassword] = useState<boolean | null>(null);
  const [paged, setPaged] = useState<PagedDocument | null>(null);
  const submitPassword = useRef<((password: string) => void) | null>(null);
  const handleSubmit = useCallback((password: string) => {
    setIncorrectPassword(null);
    submitPassword.current?.(password);
  }, []);

  // Owns the worker and its timer for these bytes and releases both on cleanup, so a late reply, a
  // worker that would start after the engines load, and a pending timer are all dropped.
  useEffect(() => {
    const controller = new AbortController();
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      controller.abort();
      clearTimeout(timer);
      worker?.terminate();
    };
    const fail = (cause: unknown) => {
      if (!controller.signal.aborted) setError(engineFailure(cause));
      stop();
    };
    const startTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => fail(new PreviewError("timeout")), OPEN_TIMEOUT_MS);
    };
    const start = async () => {
      const engines = await ensurePreviewEngines();
      if (controller.signal.aborted) return;
      const opened = startWorker(previewEngineUrl(engines.urls.openDocumentWorker, attempt));
      worker = opened;
      opened.addEventListener("error", () => fail(new PreviewError("engineStopped")));
      opened.addEventListener("messageerror", () => fail(new PreviewError("engineUnreadable")));
      opened.addEventListener("message", (event: MessageEvent<OpenDocumentResult>) => {
        if (controller.signal.aborted) return;
        const result = event.data;
        if (result.type === "password") {
          clearTimeout(timer);
          setIncorrectPassword(result.incorrect);
        } else if (result.type === "error") {
          const { type: _type, ...reported } = result;
          setError(reported);
          stop();
        } else {
          // A text document needs no more requests; ending the worker frees its archive.
          setPaged(result);
          stop();
        }
      });
      submitPassword.current = (password) => {
        startTimer();
        opened.postMessage({ type: "unlock", password } satisfies OpenDocumentRequest, []);
      };
      // The bounded read keeps its own buffer; the worker takes a copy.
      const copy = bytes.slice();
      startTimer();
      opened.postMessage({ type: "open", kind, bytes: copy.buffer } satisfies OpenDocumentRequest, [
        copy.buffer,
      ]);
    };
    start().catch((cause: unknown) => fail(cause));
    return () => {
      submitPassword.current = null;
      stop();
    };
  }, [bytes, kind, attempt]);

  if (error) {
    return (
      <PreviewFailureView failure={error} onRetry={props.onRetry}>
        {props.failureActions}
      </PreviewFailureView>
    );
  }
  if (incorrectPassword !== null) {
    return <PreviewPasswordPrompt incorrect={incorrectPassword} onSubmit={handleSubmit} />;
  }
  if (paged)
    return <PagedDocumentView document={paged} name={props.name} sizeBytes={bytes.byteLength} />;
  return <FilePanelLoading />;
}
