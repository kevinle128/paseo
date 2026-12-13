import { useTranslation } from "react-i18next";
import type { BuiltinFilePanelProps } from "../../panels";
import { PreviewDownloadButton } from "../download-button";
import { OpenElsewhereView } from "../open-elsewhere";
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
  if (props.file.extension === "dmg") return <DiskImagePanel {...props} />;
  return <OpenInAnotherApp {...props} />;
}

/** iOS and Android cannot list a disk image: the file goes to another app through the share sheet. */
function DiskImagePanel(props: BuiltinFilePanelProps) {
  const { t } = useTranslation();
  return (
    <OpenElsewhereView
      {...props}
      message={t("panels.file.preview.diskImage.nativeUnavailable")}
      actionLabel={t("panels.file.office.openInAnotherApp")}
    />
  );
}

function OpenInAnotherApp(props: BuiltinFilePanelProps) {
  const onDownload = useArchiveDownload(props);
  return (
    <PreviewFailureView failure={UNSUPPORTED} testID="archive-file-preview-unsupported">
      <PreviewDownloadButton onPress={onDownload} />
    </PreviewFailureView>
  );
}
