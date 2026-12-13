import type { BuiltinFilePanelProps } from "../../panels";
import { PreviewDownloadButton } from "../download-button";
import { PreviewFailureView } from "../preview-chrome";
import type { PreviewFailure } from "../preview-failure";
import { useArchiveDownload } from "./use-archive-download";
import { ZipArchivePanel } from "./zip-archive-view";

const UNSUPPORTED: PreviewFailure = {
  code: "archiveNativeUnsupported",
  message: "archiveNativeUnsupported",
};

/**
 * iOS and Android: a ZIP is listed from memory; every other archive opens in another app, so that
 * panel reads nothing before Download.
 */
export function ArchivePanel(props: BuiltinFilePanelProps) {
  if (props.file.extension === "zip") return <ZipArchivePanel {...props} />;
  return <OpenInAnotherApp {...props} />;
}

function OpenInAnotherApp(props: BuiltinFilePanelProps) {
  const onDownload = useArchiveDownload(props);
  return (
    <PreviewFailureView failure={UNSUPPORTED} testID="archive-file-preview-unsupported">
      <PreviewDownloadButton onPress={onDownload} />
    </PreviewFailureView>
  );
}
