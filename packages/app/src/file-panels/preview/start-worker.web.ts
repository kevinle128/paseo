import { WorkerClosedError } from "./worker-rpc";

/** A worker the browser refuses to construct (a blocked URL, a security error) is a dead engine. */
export function startWorker(url: string): Worker {
  try {
    return new Worker(url, { type: "module" });
  } catch (cause) {
    throw new WorkerClosedError(cause instanceof Error ? cause.message : String(cause));
  }
}
