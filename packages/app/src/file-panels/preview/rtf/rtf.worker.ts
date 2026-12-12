/*! Ported from t3code (MIT), apps/web/src/components/files/officePreview.worker.ts (rtf branch) @ 5769aab5. See ../LICENSE.t3code */
import { serveWorker, type WorkerScope } from "../worker-rpc";
import { openRtf } from "./rtf";
import type { RtfWorkerMethods } from "./rtf-protocol";

serveWorker<RtfWorkerMethods>(globalThis as unknown as WorkerScope, {
  open: ({ bytes }) => openRtf(bytes),
});
