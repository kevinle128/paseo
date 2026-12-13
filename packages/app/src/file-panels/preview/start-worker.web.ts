import { WorkerClosedError } from "./worker-rpc";

/**
 * A worker the browser refuses to construct (a blocked URL, a security error) is a dead engine.
 * Workers are modules unless the script needs `importScripts`, which only a classic worker has.
 */
export function startWorker(url: string, options: { type?: WorkerType } = {}): Worker {
  try {
    return new Worker(url, { type: options.type ?? "module" });
  } catch (cause) {
    throw new WorkerClosedError(cause instanceof Error ? cause.message : String(cause));
  }
}
