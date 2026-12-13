// Ported from t3code (MIT), apps/web/src/components/files/decodeImagePreview.ts @ 5769aab5. See ../LICENSE.t3code
import { previewEngineUrl } from "@/file-preview/engines/engine-url";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import { throwIfAborted } from "../../file/abort-reason";
import { startWorker } from "../start-worker.web";
import { createWorkerClient } from "../worker-rpc";
import type { ImageDecodeFormat, ImageDecodeMethods } from "./image-decode-protocol";

/**
 * Decodes a HEIF or TIFF image to PNG in a module worker of its own, closed when the decode ends.
 * `attempt` is the viewer's Try again count: it gives the worker and the decoder file new URLs. A
 * failure reaches the caller as it came; the viewer maps it with `engineFailure`.
 */
export async function decodeImagePreview(
  bytes: Uint8Array,
  format: ImageDecodeFormat,
  options: { readonly signal: AbortSignal; readonly attempt: number },
): Promise<Blob> {
  const engines = await ensurePreviewEngines();
  // The engine load can outlast the viewer, and a worker must not start for an aborted decode.
  throwIfAborted(options.signal);
  const client = createWorkerClient<ImageDecodeMethods>(
    startWorker(previewEngineUrl(engines.urls.imageDecodeWorker, options.attempt)),
  );
  try {
    // The caller keeps its bytes; the worker takes a copy to own.
    const copy = bytes.slice();
    const { png } = await client.call(
      "decode",
      {
        bytes: copy.buffer,
        format,
        heicDecoderUrl: new URL(
          previewEngineUrl(engines.urls.heicDecoder, options.attempt),
          location.href,
        ).href,
      },
      { transfer: [copy.buffer], signal: options.signal },
    );
    return png;
  } finally {
    client.close();
  }
}
