/*! Ported from t3code (MIT), apps/web/src/components/files/officePreview.worker.ts (notebook branch) @ 5769aab5. See ../LICENSE.t3code */
import { serveWorker, type WorkerScope } from "../worker-rpc";
import { openNotebook } from "./notebook-parse";
import type { NotebookWorkerMethods } from "./notebook-protocol";

serveWorker<NotebookWorkerMethods>(globalThis as unknown as WorkerScope, {
  open: ({ bytes }) => openNotebook(bytes),
});
