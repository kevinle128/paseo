// Ported from t3code (MIT), apps/web/src/components/files/DelimitedTablePreview.tsx @ 5769aab5. See ../LICENSE.t3code
import { useCallback, useMemo, useState } from "react";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import { filePanelBasename } from "../../resolve";
import type { TextFilePreviewProps } from "../../source/panel";
import { PreviewDownloadButton } from "../download-button";
import { LargeTextViewer } from "../large-text/large-text-viewer.web";
import { PreviewPositionKey, previewPositionKey } from "../large-text/position-memory";
import { useFilePreviewDownload } from "../use-file-preview-download";
import { filePreviewDelimiter } from "./delimited";

/** The table of a .csv or .tsv file, indexed by a worker so a large file does not freeze the window. */
export function DelimitedTablePreview({ text, params, workspaceId, host }: TextFilePreviewProps) {
  const delimiter = filePreviewDelimiter({ name: params.path });
  const [attempt, setAttempt] = useState(0);
  const workspaceRoot = useWorkspaceDirectory(host.id, workspaceId) ?? "";
  const name = filePanelBasename(params.path);
  const download = useFilePreviewDownload({
    serverId: host.id,
    workspaceId,
    workspaceRoot,
    path: params.path,
    fileName: name,
  });
  const failureActions = useMemo(() => <PreviewDownloadButton onPress={download} />, [download]);
  const positionKey = useMemo(
    () => previewPositionKey(host.id, workspaceId, params.path),
    [host.id, workspaceId, params.path],
  );
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  // The catalog entry claims only csv and tsv, so the delimiter is never null here.
  if (delimiter === null) return null;
  return (
    <PreviewPositionKey.Provider value={positionKey}>
      <LargeTextViewer
        key={`${params.path}:${attempt}`}
        name={name}
        text={text}
        delimiter={delimiter}
        attempt={attempt}
        onRetry={retry}
        failureActions={failureActions}
      />
    </PreviewPositionKey.Provider>
  );
}
