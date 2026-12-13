/*! Ported from t3code (MIT), apps/web/src/components/files/binaryPreview.worker.ts @ 5769aab5. See ../LICENSE.t3code */
import { previewUnlock } from "../preview-unlock";
import { ARCHIVE_ENTRY_MAX_BYTES } from "../zip/bounded-zip";
import type { ArchiveFiles, ArchiveWorkerRequest, ArchiveWorkerResult } from "./archive-protocol";
import type { DiskImageListing } from "./disk-image";
import { openArchive, readArchiveEntry } from "./open-archive";

// The worker keeps its own copy of every entry, so a second open of the same entry has bytes.
let files: ArchiveFiles = new Map();
// A disk image keeps its listing instead: its files are read from the image when asked for.
let diskImage: DiskImageListing | null = null;
let diskImageEntries: Promise<unknown> = Promise.resolve();
const reply = (result: ArchiveWorkerResult) => self.postMessage(result, { transfer: [] });

async function handle(input: Exclude<ArchiveWorkerRequest, { type: "unlock" }>, password?: string) {
  if (input.type === "entry" && diskImage) {
    // Reads finish out of order, but the viewer matches replies to requests by arrival order.
    const image = diskImage;
    const read = diskImageEntries.then(() => image.readFile(input.path, ARCHIVE_ENTRY_MAX_BYTES));
    diskImageEntries = read.catch(() => undefined);
    reply({ type: "entry", path: input.path, bytes: await read });
    return;
  }
  if (input.type === "entry") {
    reply({ type: "entry", path: input.path, bytes: readArchiveEntry(files, input.path) });
    return;
  }
  files = new Map();
  diskImage = null;
  const opened = await openArchive(input.name, input.bytes, password, files);
  diskImage = opened.diskImage ?? null;
  reply(
    opened.diskImage
      ? { type: "archive", entries: opened.entries, volume: opened.diskImage.volume }
      : { type: "archive", entries: opened.entries },
  );
}

const receive = previewUnlock(handle, reply, "previewFailed");
self.addEventListener("message", (event: MessageEvent<ArchiveWorkerRequest>) => {
  void receive(event.data);
});
