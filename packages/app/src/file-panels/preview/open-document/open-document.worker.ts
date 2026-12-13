/*! Ported from t3code (MIT), apps/web/src/components/files/officePreview.worker.ts (OpenDocument branch) @ 5769aab5. See ../LICENSE.t3code */
import { boundedArchive } from "../office/office-archive";
import { previewUnlock } from "../preview-unlock";
import { openDocument } from "./open-document";
import { unlockOpenDocument } from "./open-document-encryption";
import type {
  OpenDocumentOpen,
  OpenDocumentRequest,
  OpenDocumentResult,
} from "./open-document-protocol";

const reply = (result: OpenDocumentResult) => self.postMessage(result, { transfer: [] });

async function open(input: OpenDocumentOpen, password?: string) {
  const { archive } = await boundedArchive(input, password);
  await unlockOpenDocument(archive, password);
  reply(await openDocument(archive, input.kind));
}

const receive = previewUnlock(open, reply, "previewFailed");
self.addEventListener(
  "message",
  (event: MessageEvent<OpenDocumentRequest>) => void receive(event.data),
);
