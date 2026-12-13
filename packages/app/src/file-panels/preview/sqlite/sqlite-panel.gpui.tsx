import { useTranslation } from "react-i18next";
import type { BuiltinFilePanelProps } from "../../panels";
import { OpenElsewhereView } from "../open-elsewhere";

/** GPUI has no SQLite engine, and its sharing adapter opens a Save dialog, so the button says so. */
export function SqliteFilePanel(props: BuiltinFilePanelProps) {
  const { t } = useTranslation();
  return (
    <OpenElsewhereView
      {...props}
      message={t("panels.file.preview.sqlite.saveUnavailable")}
      actionLabel={t("panels.file.office.saveCopy")}
    />
  );
}
