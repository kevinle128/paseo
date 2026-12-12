import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import type { BuiltinFilePanelProps } from "../panels";
import { PreviewDownloadButton } from "../preview/download-button";
import { useFilePreviewDownload } from "../preview/use-file-preview-download";

/**
 * The Download action of a text panel's failure view. It is its own component so the download
 * hooks run only in a failure view, not for every text panel.
 */
export function SourceDownloadButton({
  file,
  params,
  workspaceId,
  host,
}: Pick<BuiltinFilePanelProps, "file" | "params" | "workspaceId" | "host">) {
  const workspaceRoot = useWorkspaceDirectory(host.id, workspaceId) ?? "";
  const download = useFilePreviewDownload({
    serverId: host.id,
    workspaceId,
    workspaceRoot,
    path: params.path,
    fileName: file.name,
  });
  return <PreviewDownloadButton onPress={download} />;
}
