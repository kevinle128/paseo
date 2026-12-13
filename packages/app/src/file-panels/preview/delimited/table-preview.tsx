// Ported from t3code (MIT), apps/mobile/src/features/files/DelimitedFilePreview.tsx @ 5769aab5. See ../LICENSE.t3code
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { TextFilePreviewProps } from "../../source/panel";
import { PreviewNotice } from "../preview-chrome";
import { filePreviewDelimiter, parseDelimitedPreview } from "./delimited";

/** A bounded table of the first rows and columns: native has no worker-backed virtual table. */
export function DelimitedTablePreview({ text, params, truncated }: TextFilePreviewProps) {
  const { t } = useTranslation();
  const delimiter = filePreviewDelimiter({ name: params.path });
  const table = useMemo(
    () =>
      delimiter ? parseDelimitedPreview(text, delimiter, { inputComplete: !truncated }) : null,
    [text, delimiter, truncated],
  );
  // The catalog entry claims only csv and tsv, so the delimiter is never null here.
  if (!table) return null;
  if (table.rows.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>{t("panels.file.preview.table.empty")}</Text>
      </View>
    );
  }
  return (
    <View style={styles.root}>
      {table.truncated ? (
        <PreviewNotice>{t("panels.file.preview.table.limited")}</PreviewNotice>
      ) : null}
      <ScrollView style={styles.root}>
        <ScrollView horizontal>
          <View>
            {table.rows.map((row, rowIndex) => (
              // Positions identify source rows and columns.
              // oxlint-disable-next-line react/no-array-index-key
              <View key={rowIndex} style={styles.row}>
                {row.map((cell, columnIndex) => (
                  // oxlint-disable-next-line react/no-array-index-key
                  <View key={columnIndex} style={rowIndex === 0 ? styles.headerCell : styles.cell}>
                    <Text selectable style={rowIndex === 0 ? styles.headerText : styles.text}>
                      {cell}
                    </Text>
                  </View>
                ))}
              </View>
            ))}
          </View>
        </ScrollView>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create((theme) => {
  const cell = {
    width: 192,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
  } as const;
  const text = { fontSize: theme.fontSize.sm, color: theme.colors.foreground } as const;
  return {
    root: { flex: 1, minHeight: 0 },
    empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: theme.spacing[6] },
    emptyText: { fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted },
    row: { flexDirection: "row" },
    cell,
    headerCell: { ...cell, backgroundColor: theme.colors.surface2 },
    text,
    headerText: { ...text, fontWeight: theme.fontWeight.semibold },
  };
});
