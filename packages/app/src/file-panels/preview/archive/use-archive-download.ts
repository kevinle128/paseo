import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import type { BuiltinFilePanelProps } from "../../panels";
import { useFilePreviewDownload } from "../use-file-preview-download";

/** The download of the archive file itself. An entry is never saved on its own. */
export function useArchiveDownload({
  file,
  host,
  workspaceId,
  params,
}: BuiltinFilePanelProps): () => void {
  const workspaceRoot = useWorkspaceDirectory(host.id, workspaceId) ?? "";
  return useFilePreviewDownload({
    serverId: host.id,
    workspaceId,
    workspaceRoot,
    path: params.path,
    fileName: file.name,
  });
}
