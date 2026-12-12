import { useCallback, useMemo } from "react";
import { resolveFilePreviewReadTarget } from "@/file-explorer/preview-target";
import { useFileDownload } from "@/hooks/use-file-download";

/**
 * Downloads the previewed file through the explorer's download pipeline. It resolves the target
 * from the file pane's own inputs (`path` as the tab opened it, and the workspace root), so a `~/`
 * path downloads the file the pane reads. Do not pass `file.path`: it is root-prefixed.
 */
export function useFilePreviewDownload(input: {
  serverId: string;
  workspaceId?: string | null;
  workspaceRoot: string;
  path: string;
  fileName: string;
}): () => void {
  const { serverId, workspaceId, workspaceRoot, path, fileName } = input;
  const target = useMemo(
    () => (path ? resolveFilePreviewReadTarget({ path, workspaceRoot }) : null),
    [path, workspaceRoot],
  );
  const downloadFile = useFileDownload({
    serverId,
    workspaceId,
    workspaceRoot: target?.cwd ?? workspaceRoot,
  });
  return useCallback(() => {
    if (target) downloadFile({ fileName, path: target.path });
  }, [downloadFile, fileName, target]);
}
