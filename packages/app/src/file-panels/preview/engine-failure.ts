import { EngineLoadError } from "@/file-preview/engines/engine-load-error";
import { PreviewError, previewFailure, type PreviewFailure } from "./preview-failure";
import { WorkerClosedError } from "./worker-rpc";

/**
 * The failure to show when a preview worker call or the engine host load rejects. An engine host
 * that did not load, and a worker that failed to start, died or was blocked, are all
 * `engineUnreadable` ("The preview engine could not be loaded") in every format, so the user sees
 * one text. Any other error (a coded parser failure, a timeout) keeps its own code or message.
 */
export function engineFailure(error: unknown): PreviewFailure {
  const unreadable =
    error instanceof EngineLoadError ||
    error instanceof WorkerClosedError ||
    (error instanceof PreviewError && error.code === "engineStopped");
  return previewFailure(unreadable ? new PreviewError("engineUnreadable") : error, "previewFailed");
}
