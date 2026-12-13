// Ported from t3code (MIT), apps/web/src/components/media/AttachmentImage.tsx @ 5769aab5. See ../LICENSE.t3code
import { useFileBytes, type PluginFile } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ZoomableImage } from "@/components/zoomable-viewport/image";
import { FilePanelLoading } from "../../loading";
import { PreviewDownloadButton } from "../download-button";
import { engineFailure } from "../engine-failure";
import { mediaMimeTypeFromExtension } from "../kind";
import { IMAGE_DECODE_MAX_BYTES } from "../limits";
import { bytesKey } from "../office/bytes-key";
import { PreviewFailureView } from "../preview-chrome";
import { previewDownloadFailure, previewFailure, type PreviewFailure } from "../preview-failure";
import { usePreviewReadCap } from "../read-cap";
import { CallAbortedError } from "../worker-rpc";
import { decodeImagePreview } from "./decode-image-preview.web";
import { imageDecodeFormat, type ImageDecodeFormat } from "./image-decode-protocol";
import { LOAD_FAILED, UrlImage, type ImagePreviewProps } from "./url-image";

/**
 * The image viewer for web and Electron. The browser draws the file first; a HEIC, HEIF, TIF or
 * TIFF file it cannot draw is decoded to PNG in a worker. Every other format is drawn from the
 * file's URL, with no read cap, as the browser draws any image.
 */
export function ImagePreview({
  file,
  hostId,
  onDownload,
  cap = IMAGE_DECODE_MAX_BYTES,
}: ImagePreviewProps) {
  const format = imageDecodeFormat(file.extension);
  if (!format) return <UrlImage file={file} onDownload={onDownload} />;
  return (
    <DecodableImage file={file} hostId={hostId} format={format} cap={cap} onDownload={onDownload} />
  );
}

/**
 * Owns the cap and the retry count, so both outlive Try again. The read is keyed by the count: Try
 * again unmounts it and its new read opens the file again.
 */
function DecodableImage({
  file,
  hostId,
  format,
  cap,
  onDownload,
}: {
  file: PluginFile;
  hostId: string;
  format: ImageDecodeFormat;
  cap: number;
  onDownload: () => void;
}) {
  const readCap = usePreviewReadCap(file, cap, hostId);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  return (
    <ImageRead
      key={attempt}
      file={file}
      format={format}
      maxBytes={readCap.maxBytes}
      onLoadAnyway={readCap.loadAnyway}
      onRetry={retry}
      onDownload={onDownload}
    />
  );
}

function ImageRead({
  file,
  format,
  maxBytes,
  onLoadAnyway,
  onRetry,
  onDownload,
}: {
  file: PluginFile;
  format: ImageDecodeFormat;
  maxBytes: number;
  onLoadAnyway: () => void;
  onRetry: () => void;
  onDownload: () => void;
}) {
  const read = useFileBytes(file, { maxBytes });
  if (read.status === "loading") return <FilePanelLoading />;
  if (read.status === "error") {
    const tooLarge = previewDownloadFailure(read.error);
    return (
      <PreviewFailureView
        failure={previewFailure(read.error, "fileLoadFailed")}
        onLoadAnyway={tooLarge ? onLoadAnyway : undefined}
        onRetry={onRetry}
      >
        <PreviewDownloadButton onPress={onDownload} />
      </PreviewFailureView>
    );
  }
  // A new file version is a new byte array, so it mounts a viewer with no state of the old one.
  return (
    <ImageVersion
      key={bytesKey(read.bytes)}
      bytes={read.bytes}
      format={format}
      mimeType={mediaMimeTypeFromExtension(`.${file.extension}`) ?? "application/octet-stream"}
      onDownload={onDownload}
    />
  );
}

type Decoded =
  | { status: "idle" }
  | { status: "decoding" }
  | { status: "ready"; url: string }
  | { status: "error"; failure: PreviewFailure };

/**
 * A blob URL of the bytes, revoked when the bytes change or the viewer unmounts. A file too large
 * to copy into a blob (a RangeError) is `failed`, so the viewer shows its failure and Download.
 */
function useObjectUrl(
  bytes: Uint8Array,
  mimeType: string,
): { url: string | null; failed: boolean } {
  const [state, setState] = useState<{ url: string | null; failed: boolean }>({
    url: null,
    failed: false,
  });
  useEffect(() => {
    let created: string;
    try {
      // The read returns an array over a plain buffer; the type only says it could be shared.
      created = URL.createObjectURL(
        new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mimeType }),
      );
    } catch {
      setState({ url: null, failed: true });
      return;
    }
    setState({ url: created, failed: false });
    return () => URL.revokeObjectURL(created);
  }, [bytes, mimeType]);
  return state;
}

/**
 * Decodes the bytes to a PNG blob URL in a worker, once `bytes` is not null. Cleanup aborts a
 * pending decode and revokes the URL, and a result that arrives after that is dropped.
 */
function useDecodedImage(
  bytes: Uint8Array | null,
  format: ImageDecodeFormat,
  attempt: number,
): Decoded {
  const [result, setResult] = useState<{
    bytes: Uint8Array;
    attempt: number;
    value: Exclude<Decoded, { status: "idle" | "decoding" }>;
  } | null>(null);
  useEffect(() => {
    if (!bytes) return;
    const controller = new AbortController();
    let url: string | null = null;
    void (async () => {
      try {
        const png = await decodeImagePreview(bytes, format, {
          signal: controller.signal,
          attempt,
        });
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(png);
        setResult({ bytes, attempt, value: { status: "ready", url } });
      } catch (cause) {
        if (controller.signal.aborted || cause instanceof CallAbortedError) return;
        setResult({ bytes, attempt, value: { status: "error", failure: engineFailure(cause) } });
      }
    })();
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [bytes, format, attempt]);
  if (!bytes) return { status: "idle" };
  if (result?.bytes !== bytes || result.attempt !== attempt) return { status: "decoding" };
  return result.value;
}

function ImageVersion({
  bytes,
  format,
  mimeType,
  onDownload,
}: {
  bytes: Uint8Array;
  format: ImageDecodeFormat;
  mimeType: string;
  onDownload: () => void;
}) {
  const { url: sourceUrl, failed: sourceFailed } = useObjectUrl(bytes, mimeType);
  const [decodeRequested, setDecodeRequested] = useState(false);
  // Try again after a decode failure gives the worker and the decoder new URLs and decodes the same
  // bytes again; it does not read the file again.
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  const decoded = useDecodedImage(
    decodeRequested && sourceUrl !== null ? bytes : null,
    format,
    attempt,
  );
  const [decodedFailed, setDecodedFailed] = useState(false);
  // `handleError` stays one function for the life of the viewer, or the image measures itself
  // again on every state change. It reads the decode status through a ref.
  const decodedReady = useRef(false);
  useEffect(() => {
    decodedReady.current = decoded.status === "ready";
  }, [decoded.status]);
  const handleError = useCallback(() => {
    if (decodedReady.current) setDecodedFailed(true);
    else setDecodeRequested(true);
  }, []);
  const decodeFailure = useMemo(
    () => (decoded.status === "error" ? decoded.failure : null),
    [decoded],
  );
  if (sourceFailed) {
    return (
      <PreviewFailureView failure={LOAD_FAILED}>
        <PreviewDownloadButton onPress={onDownload} />
      </PreviewFailureView>
    );
  }
  if (sourceUrl === null) return <FilePanelLoading />;
  if (decodeFailure) {
    return (
      <PreviewFailureView failure={decodeFailure} onRetry={retry}>
        <PreviewDownloadButton onPress={onDownload} />
      </PreviewFailureView>
    );
  }
  if (decodedFailed) {
    return (
      <PreviewFailureView failure={LOAD_FAILED}>
        <PreviewDownloadButton onPress={onDownload} />
      </PreviewFailureView>
    );
  }
  // The URL changes from the file's own to the decoded one by prop, and the image keys its own size
  // by URL, so there is no `key` here.
  return (
    <>
      <ZoomableImage
        uri={decoded.status === "ready" ? decoded.url : sourceUrl}
        onError={handleError}
        testID="image-file-preview"
      />
      {decoded.status === "decoding" ? <FilePanelLoading /> : null}
    </>
  );
}
