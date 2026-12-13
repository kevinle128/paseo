// Ported from t3code (MIT), apps/web/src/components/files/OfficeViewer.tsx (ExtendedOfficeViewer, document and sheet paths) @ 5769aab5. See ../LICENSE.t3code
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
import { OdsWorkbookView } from "./ods-workbook-view.web";
import type {
  OdsWorkbook,
  OpenDocumentRequest,
  OpenDocumentResult,
} from "./open-document-protocol";

/** How long the worker may take to open a document, and again after each password, in milliseconds. */
const OPEN_TIMEOUT_MS = 30_000;
/** Sheet pages of 32 rows kept in the window; an older page is asked for again when needed. */
const MAX_CACHED_SHEET_PAGES = 12;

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
  const [workbook, setWorkbook] = useState<OdsWorkbook | null>(null);
  const [sheetCopy, setSheetCopy] = useState<{ sheet: number; text: string } | null>(null);
  const [sheetPages, setSheetPages] = useState<Map<string, string[][]>>(() => new Map());
  // A sheet page is asked for once; the key leaves the set when its rows arrive.
  const pendingPages = useRef(new Set<string>());
  const workerRef = useRef<Worker | null>(null);
  const submitPassword = useRef<((password: string) => void) | null>(null);
  const handleSubmit = useCallback((password: string) => {
    setIncorrectPassword(null);
    submitPassword.current?.(password);
  }, []);
  const loadSheetPage = useCallback((sheet: number, index: number) => {
    const key = `${sheet}:${index}`;
    if (pendingPages.current.has(key)) return;
    pendingPages.current.add(key);
    workerRef.current?.postMessage(
      { type: "sheet-page", sheet, index } satisfies OpenDocumentRequest,
      [],
    );
  }, []);
  const copySheet = useCallback((sheet: number) => {
    workerRef.current?.postMessage({ type: "sheet-copy", sheet } satisfies OpenDocumentRequest, []);
  }, []);

  // Owns the worker and its timer for these bytes and releases both on cleanup, so a late reply, a
  // worker that would start after the engines load, and a pending timer are all dropped.
  useEffect(() => {
    const controller = new AbortController();
    const pending = pendingPages.current;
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
      workerRef.current = opened;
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
        } else if (result.type === "ods") {
          // A workbook keeps its worker: later pages and the text of a sheet come from it.
          clearTimeout(timer);
          setWorkbook(result);
          opened.postMessage({ type: "sheet-copy", sheet: 0 } satisfies OpenDocumentRequest, []);
        } else if (result.type === "sheet-copy") {
          setSheetCopy(result);
        } else if (result.type === "sheet-page") {
          const key = `${result.sheet}:${result.index}`;
          pendingPages.current.delete(key);
          setSheetPages((old) => {
            const next = new Map(old);
            next.set(key, result.rows);
            const oldest = next.keys().next();
            if (next.size > MAX_CACHED_SHEET_PAGES && !oldest.done) next.delete(oldest.value);
            return next;
          });
        } else if (result.type === "document") {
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
      workerRef.current = null;
      pending.clear();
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
  if (workbook) {
    return (
      <OdsWorkbookView
        workbook={workbook}
        name={props.name}
        sizeBytes={bytes.byteLength}
        pages={sheetPages}
        copy={sheetCopy}
        onLoadPage={loadSheetPage}
        onSelectSheet={copySheet}
      />
    );
  }
  if (paged)
    return <PagedDocumentView document={paged} name={props.name} sizeBytes={bytes.byteLength} />;
  return <FilePanelLoading />;
}
