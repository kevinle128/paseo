import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import type { BuiltinFilePanelProps } from "../../panels";
import { previewByteLimit } from "../limits";
import { useFilePreviewDownload } from "../use-file-preview-download";
import { OpenDocumentPreview } from "./open-document-preview.web";

/** OpenDocument presentation: the deck's slides, rendered in a worker. */
export function OdpFilePanel({ file, host, workspaceId, params }: BuiltinFilePanelProps) {
  const workspaceRoot = useWorkspaceDirectory(host.id, workspaceId) ?? "";
  const download = useFilePreviewDownload({
    serverId: host.id,
    workspaceId,
    workspaceRoot,
    path: params.path,
    fileName: file.name,
  });
  return (
    <OpenDocumentPreview
      file={file}
      hostId={host.id}
      kind="odp"
      cap={previewByteLimit("odp") ?? Infinity}
      onDownload={download}
    />
  );
}
