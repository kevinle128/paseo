import { useTranslation } from "react-i18next";
import type { BuiltinFilePanelProps } from "../../panels";
import { OpenElsewhereView } from "../open-elsewhere";

/** iOS and Android have no SQLite engine: the file goes to another app through the share sheet. */
export function SqliteFilePanel(props: BuiltinFilePanelProps) {
  const { t } = useTranslation();
  return (
    <OpenElsewhereView
      {...props}
      message={t("panels.file.preview.sqlite.nativeUnavailable")}
      actionLabel={t("panels.file.office.openInAnotherApp")}
    />
  );
}
