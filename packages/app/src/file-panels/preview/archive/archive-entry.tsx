// Ported from t3code (MIT), apps/web/src/components/files/BinaryViewer.tsx @ 5769aab5. See ../LICENSE.t3code
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { View } from "react-native";
import { ZoomableImage } from "@/components/zoomable-viewport/image";
import { FilePanelLoading } from "../../loading";
import { ThemedFileSourceView } from "../../source/panel";
import { filePreviewKind, type FilePreviewKind } from "../kind";
import { PreviewFailureView, PreviewNotice } from "../preview-chrome";
import type { PreviewFailure } from "../preview-failure";
import { decodeFileText, FILE_TEXT_PREVIEW_MAX_BYTES } from "../text-decode";
import { archiveImageUrl } from "./archive-image-url";

function EntryImage({
  url,
  path,
  onFailed,
}: {
  url: string;
  path: string;
  onFailed: (url: string) => void;
}) {
  const handleError = useCallback(() => onFailed(url), [onFailed, url]);
  return (
    <ZoomableImage
      uri={url}
      accessibilityLabel={path}
      testID="archive-entry-image"
      onError={handleError}
    />
  );
}

const NOT_PREVIEWABLE: PreviewFailure = {
  code: "archiveEntryNotPreviewable",
  message: "archiveEntryNotPreviewable",
};

/** Kinds shown as source text: HTML, Markdown, Mermaid, notebooks and RTF never render. */
const TEXT_KINDS: ReadonlySet<FilePreviewKind> = new Set([
  "text",
  "markdown",
  "html",
  "mermaid",
  "ipynb",
  "rtf",
  "unsupported",
]);

interface EntryText {
  readonly text: string;
  readonly truncated: boolean;
}

function entryText(kind: FilePreviewKind, bytes: Uint8Array<ArrayBuffer>): EntryText | null {
  if (!TEXT_KINDS.has(kind)) return null;
  const truncated = bytes.length > FILE_TEXT_PREVIEW_MAX_BYTES;
  const decoded = decodeFileText(bytes.subarray(0, FILE_TEXT_PREVIEW_MAX_BYTES), {
    strict: true,
    truncated,
  });
  return decoded.ok ? { text: decoded.text, truncated } : null;
}

/**
 * One entry of an archive, shown from memory: text as read-only source, an image as an image,
 * anything else as a failure. The entry bytes are never saved, and `download` saves the archive.
 */
export function ArchiveEntryView({
  path,
  bytes,
  download,
}: {
  readonly path: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
  /** The Download button of the panel, shown in this view's failure. */
  readonly download: ReactNode;
}) {
  const { t } = useTranslation();
  const kind = filePreviewKind({ name: path });
  const text = useMemo(() => entryText(kind, bytes), [kind, bytes]);
  const [image, setImage] = useState<{ bytes: Uint8Array<ArrayBuffer>; url: string } | null>(null);
  const [failedImage, setFailedImage] = useState<string | null>(null);
  useEffect(() => {
    if (kind !== "image") return;
    const created = archiveImageUrl(path, bytes);
    setImage({ bytes, url: created.url });
    return created.revoke;
  }, [bytes, path, kind]);
  const location = useMemo(() => ({ path }), [path]);
  if (kind === "image") {
    const url = image?.bytes === bytes ? image.url : null;
    if (!url) return <FilePanelLoading />;
    // A format the platform cannot decode (HEIC or TIFF on the web) must not stay on loading.
    if (failedImage === url) return notPreviewable(download);
    return <EntryImage key={url} url={url} path={path} onFailed={setFailedImage} />;
  }
  if (!text) return notPreviewable(download);
  return (
    <View style={styles.container}>
      {text.truncated ? (
        <PreviewNotice>{t("panels.file.preview.archive.textLimited")}</PreviewNotice>
      ) : null}
      <ThemedFileSourceView
        content={text.text}
        filename={path}
        location={location}
        navigationRevision={0}
        presentation="highlighted"
      />
    </View>
  );
}

function notPreviewable(download: ReactNode) {
  return (
    <PreviewFailureView failure={NOT_PREVIEWABLE} testID="archive-entry-failure">
      {download}
    </PreviewFailureView>
  );
}

const styles = StyleSheet.create({ container: { flex: 1, minHeight: 0 } });
