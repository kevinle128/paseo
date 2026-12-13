/*! Ported from t3code (MIT), apps/web/src/components/files/binaryPreview.worker.ts @ 5769aab5. See ../LICENSE.t3code */
import { previewUnlock } from "../preview-unlock";
import type { ArchiveFiles, ArchiveWorkerRequest, ArchiveWorkerResult } from "./archive-protocol";
import { openArchive, readArchiveEntry } from "./open-archive";

// The worker keeps its own copy of every entry, so a second open of the same entry has bytes.
let files: ArchiveFiles = new Map();
const reply = (result: ArchiveWorkerResult) => self.postMessage(result, { transfer: [] });

async function handle(input: Exclude<ArchiveWorkerRequest, { type: "unlock" }>, password?: string) {
  if (input.type === "entry") {
    reply({ type: "entry", path: input.path, bytes: readArchiveEntry(files, input.path) });
    return;
  }
  files = new Map();
  reply({ type: "archive", entries: await openArchive(input.name, input.bytes, password, files) });
}

const receive = previewUnlock(handle, reply, "previewFailed");
self.addEventListener("message", (event: MessageEvent<ArchiveWorkerRequest>) => {
  void receive(event.data);
});
