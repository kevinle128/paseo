import { UrlImage, type ImagePreviewProps } from "./url-image";

/**
 * The image viewer for iOS, Android and GPUI: the platform decoder draws the file, and a format it
 * cannot draw shows "Unable to load image" with Download. Web and Electron use `.web.tsx`.
 */
export function ImagePreview({ file, onDownload }: ImagePreviewProps) {
  return <UrlImage file={file} onDownload={onDownload} />;
}
