import type { BuiltinFilePanelProps } from "../panels";
import { PreviewFailureView } from "../preview/preview-chrome";
import type { PreviewFailure } from "../preview/preview-failure";
import { SourceDownloadButton } from "./source-download-button";

/** The "too large to preview" view of a text panel whose read has a cap: the file's size, Load anyway, and Download. */
export function ReadCapFailure({
  file,
  params,
  workspaceId,
  host,
  failure,
  onLoadAnyway,
}: Pick<BuiltinFilePanelProps, "file" | "params" | "workspaceId" | "host"> & {
  failure: PreviewFailure;
  onLoadAnyway: () => void;
}) {
  return (
    <PreviewFailureView failure={failure} onLoadAnyway={onLoadAnyway}>
      <SourceDownloadButton file={file} params={params} workspaceId={workspaceId} host={host} />
    </PreviewFailureView>
  );
}
