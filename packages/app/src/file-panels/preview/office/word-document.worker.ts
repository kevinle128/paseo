// Ported from t3code (MIT), apps/web/src/components/files/office/document.worker.ts @ 5769aab5. See ../LICENSE.t3code
// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See ../LICENSE.opencode.
/*! Contains code ported from t3code (MIT). See ../LICENSE.t3code */
/*! Contains code adapted from opencode (MIT). Copyright (c) 2025 opencode. See ../LICENSE.opencode */
import { serveWorker, Transfer, type WorkerScope } from "../worker-rpc";
import { openWordDocument, pageSize } from "./word-document";
import type { WordMethods } from "./word-protocol";

// One worker holds one open Word document. The window terminates the worker when the document closes, which is the only
// way the engine's memory is given back.

/** The document this worker opened, once it has. */
const opened: { value: Awaited<ReturnType<typeof openWordDocument>> | undefined } = {
  value: undefined,
};

// The app compiles with the DOM lib, where `self` is a `Window` whose `postMessage` does not match a worker scope.
serveWorker<WordMethods>(globalThis as unknown as WorkerScope, {
  open: async (input) => {
    if (opened.value) throw new Error("The worker already holds a document");

    // SAFETY: a worker's global scope is a FontFaceSource, whose `fonts` is a FontFaceSet (CSS Font Loading, exposed to
    // workers). The window's types declare it on documents only. Without one, the canvas keeps the system's fonts.
    const fonts = "fonts" in self ? (self.fonts as FontFaceSet) : undefined;
    const loaded = await openWordDocument(new Uint8Array(input.bytes), fonts);

    opened.value = loaded;

    return { pages: loaded.pages().map(pageSize), loading: loaded.loading() };
  },
  layout: () => required().step(),
  paint: async (input, signal) => {
    const painted = await required().paint(input.index, input.scale, input.ratio, signal);

    return painted ? new Transfer(painted, [painted.bitmap]) : undefined;
  },
  vectors: (input) => {
    required().vectors(input);

    return undefined;
  },
  build: (input) => {
    required().built(input.index);

    return undefined;
  },
  text: (input) => required().text(input.index),
  bookmark: (input) => required().target(input.name),
});

function required() {
  if (!opened.value) throw new Error("The worker holds no document");

  return opened.value;
}
