import { useTranslation } from "react-i18next";
import type { BuiltinFilePanelProps } from "../../panels";
import { OpenElsewhereView } from "../open-elsewhere";

/** iOS and Android have no OpenDocument spreadsheet viewer: the file goes to another app through the share sheet. */
export function OdsFilePanel(props: BuiltinFilePanelProps) {
  const { t } = useTranslation();
  const format = t("panels.file.filePanels.builtin.ods");
  return (
    <OpenElsewhereView
      {...props}
      message={t("panels.file.office.nativeUnavailable", { format })}
      actionLabel={t("panels.file.office.openInAnotherApp")}
    />
  );
}
