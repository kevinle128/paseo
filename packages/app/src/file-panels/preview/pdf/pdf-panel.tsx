import { useMemo } from "react";
import { useFileUrl } from "@getpaseo/plugin/client";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import { DocumentFrame } from "../../document-frame";
import { FilePanelLoading } from "../../loading";
import type { BuiltinFilePanelProps } from "../../panels";
import { PreviewDownloadButton } from "../download-button";
import { PreviewFailureView } from "../preview-chrome";
import { useFilePreviewDownload } from "../use-file-preview-download";

/** PDF: the document in a frame. The platform's viewer renders it; Android has none and says so. */
export function PdfFilePanel({ file, host, workspaceId, params }: BuiltinFilePanelProps) {
  const url = useFileUrl(file);
  const workspaceRoot = useWorkspaceDirectory(host.id, workspaceId) ?? "";
  const download = useFilePreviewDownload({
    serverId: host.id,
    workspaceId,
    workspaceRoot,
    path: params.path,
    fileName: file.name,
  });
  const message = url.status === "error" ? url.error.message : null;
  const failure = useMemo(() => (message === null ? null : { message }), [message]);
  if (url.status !== "ready") {
    return failure ? (
      <PreviewFailureView failure={failure}>
        <PreviewDownloadButton onPress={download} />
      </PreviewFailureView>
    ) : (
      <FilePanelLoading />
    );
  }
  return <DocumentFrame url={url.url} testID="pdf-file-preview" />;
}
