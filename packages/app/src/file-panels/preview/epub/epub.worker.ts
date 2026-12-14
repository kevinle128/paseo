/*! Ported from t3code (MIT), apps/web/src/components/files/officePreview.worker.ts (EPUB branch) @ 5769aab5. See ../LICENSE.t3code */
import type { EpubRequest, EpubResult } from "./epub-protocol";
import { createEpubSession } from "./epub-session";

const session = createEpubSession((result: EpubResult) =>
  self.postMessage(result, { transfer: [] }),
);
self.addEventListener(
  "message",
  (event: MessageEvent<EpubRequest>) => void session.receive(event.data),
);
