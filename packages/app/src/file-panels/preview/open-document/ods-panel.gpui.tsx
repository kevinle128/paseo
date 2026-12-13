import { useTranslation } from "react-i18next";
import type { BuiltinFilePanelProps } from "../../panels";
import { OpenElsewhereView } from "../open-elsewhere";

/** GPUI has no OpenDocument spreadsheet viewer, and its sharing adapter opens a Save dialog, so the button says so. */
export function OdsFilePanel(props: BuiltinFilePanelProps) {
  const { t } = useTranslation();
  const format = t("panels.file.filePanels.builtin.ods");
  return (
    <OpenElsewhereView
      {...props}
      message={t("panels.file.office.saveUnavailable", { format })}
      actionLabel={t("panels.file.office.saveCopy")}
    />
  );
}
