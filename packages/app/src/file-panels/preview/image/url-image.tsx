import { useFileUrl, type PluginFile } from "@getpaseo/plugin/client";
import { useCallback, useState } from "react";
import { ZoomableImage } from "@/components/zoomable-viewport/image";
import { FilePanelLoading } from "../../loading";
import { PreviewDownloadButton } from "../download-button";
import { PreviewFailureView } from "../preview-chrome";
import { previewFailure, type PreviewFailure } from "../preview-failure";

export interface ImagePreviewProps {
  readonly file: PluginFile;
  readonly hostId: string;
  /** Starts the Download of the failed file. */
  readonly onDownload: () => void;
  /** HEIC, HEIF and TIFF over this size wait for "Load anyway". Tests pass a small value. */
  readonly cap?: number;
}

/** What every image failure view shows when the picture itself does not draw. */
export const LOAD_FAILED: PreviewFailure = {
  code: "imageLoadFailed",
  message: "imageLoadFailed",
};

/**
 * An image the platform draws from the file's URL. A URL that does not draw shows the failure with
 * Download, and the failure ends by itself when the file changes, because the new version has a
 * new URL. No `key` on the image: it would reset the user's zoom on every reload of one picture.
 */
export function UrlImage({ file, onDownload }: Pick<ImagePreviewProps, "file" | "onDownload">) {
  const [attempt, setAttempt] = useState(0);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const url = useFileUrl(file, { refreshKey: attempt });
  // A retry reads the file again and makes a new URL.
  const retry = useCallback(() => {
    setFailedUrl(null);
    setAttempt((value) => value + 1);
  }, []);
  const readyUrl = url.status === "ready" ? url.url : null;
  // Changes only with the URL: the image measures itself again whenever this callback changes.
  const handleError = useCallback(() => setFailedUrl(readyUrl), [readyUrl]);
  if (url.status === "loading") return <FilePanelLoading />;
  if (url.status === "error") {
    return (
      <PreviewFailureView failure={previewFailure(url.error, "fileLoadFailed")} onRetry={retry}>
        <PreviewDownloadButton onPress={onDownload} />
      </PreviewFailureView>
    );
  }
  if (failedUrl === url.url) {
    return (
      <PreviewFailureView failure={LOAD_FAILED} onRetry={retry}>
        <PreviewDownloadButton onPress={onDownload} />
      </PreviewFailureView>
    );
  }
  return <ZoomableImage uri={url.url} onError={handleError} testID="image-file-preview" />;
}
