import { useTranslation } from "react-i18next";
import type { BuiltinFilePanelProps } from "../../panels";
import { OpenElsewhereView } from "../open-elsewhere";
import { previewFailureKey } from "../preview-failure";
import { ZipArchivePanel } from "./zip-archive-view";

/**
 * GPUI lists a ZIP like iOS and Android. Every other archive has no viewer here, and the sharing
 * adapter opens a Save dialog, so the button says so.
 */
export function ArchivePanel(props: BuiltinFilePanelProps) {
  if (props.file.extension === "zip") return <ZipArchivePanel {...props} />;
  return <SaveCopyView {...props} />;
}

function SaveCopyView(props: BuiltinFilePanelProps) {
  const { t } = useTranslation();
  return (
    <OpenElsewhereView
      {...props}
      message={t(previewFailureKey("archiveSaveUnavailable"))}
      actionLabel={t("panels.file.office.saveCopy")}
    />
  );
}
