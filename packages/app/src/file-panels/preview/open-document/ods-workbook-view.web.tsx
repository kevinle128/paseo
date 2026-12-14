// Ported from t3code (MIT), apps/web/src/components/files/OfficeViewer.tsx (ExtendedOfficeViewer, sheet path) @ 5769aab5. See ../LICENSE.t3code
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import { useCallback, useContext, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { DropdownTrigger } from "@/components/ui/dropdown-trigger";
import { formatFileSize } from "@/utils/format-file-size";
import { PreviewPositionKey } from "../large-text/position-memory";
import { ThemedVirtualTable } from "../large-text/virtual-table.web";
import { PreviewNotice } from "../preview-chrome";
import type { OdsWorkbook } from "./open-document-protocol";

export interface OdsWorkbookViewProps {
  readonly workbook: OdsWorkbook;
  /** The file name; the table name is "<name>: <sheet name>". */
  readonly name: string;
  readonly sizeBytes: number;
  /** Pages of rows after the first, by `<sheet>:<page>`. */
  readonly pages: ReadonlyMap<string, string[][]>;
  /** The TSV of one sheet, once the worker has sent it. */
  readonly copy: { readonly sheet: number; readonly text: string } | null;
  readonly onLoadPage: (sheet: number, index: number) => void;
  readonly onSelectSheet: (sheet: number) => void;
}

function SheetOption(props: {
  readonly index: number;
  readonly label: string;
  readonly selected: boolean;
  readonly onSelect: (index: number) => void;
}) {
  const { index, onSelect } = props;
  const select = useCallback(() => onSelect(index), [index, onSelect]);
  return (
    <DropdownMenuItem selected={props.selected} onSelect={select} testID={`ods-sheet-${index}`}>
      {props.label}
    </DropdownMenuItem>
  );
}

/** The sheets of a workbook: a sheet bar, the counts, a notice and the shared virtual table. */
export function OdsWorkbookView(props: OdsWorkbookViewProps): ReactElement {
  const { t, i18n } = useTranslation();
  const { workbook, onLoadPage, onSelectSheet } = props;
  const [page, setPage] = useState(0);
  const [copyAsked, setCopyAsked] = useState(false);
  const positionKey = useContext(PreviewPositionKey);
  const sheets = workbook.sheets;
  const count = sheets.length;
  // The sheets keep their source positions, so the position is their identity.
  const sheetIndexes = useMemo(() => Array.from({ length: count }, (_, index) => index), [count]);
  const sheet = sheets[page];
  const copyText = props.copy?.sheet === page ? props.copy.text : undefined;
  const sheetName = useCallback(
    (index: number) =>
      sheets[index]?.name ?? t("panels.file.preview.sheet.name", { number: index + 1 }),
    [sheets, t],
  );
  const selectPage = useCallback(
    (index: number) => {
      if (index !== page) onSelectSheet(index);
      setCopyAsked(false);
      setPage(index);
    },
    [onSelectSheet, page],
  );
  const handlePrevious = useCallback(() => selectPage(page - 1), [page, selectPage]);
  const handleNext = useCallback(() => selectPage(page + 1), [page, selectPage]);
  // Select all and Copy copies the whole sheet. Until the worker has sent its text, the copy is
  // held back and the user is told, so a copy never holds only the rows on screen.
  const copyAll = useCallback(
    (clipboard: DataTransfer) => {
      if (copyText === undefined) {
        setCopyAsked(true);
        return;
      }
      clipboard.setData("text/plain", copyText);
    },
    [copyText],
  );
  const getRows = useCallback(
    (index: number) => (index === 0 ? sheet?.rows : props.pages.get(`${page}:${index}`)),
    [page, props.pages, sheet],
  );
  const loadPage = useCallback((index: number) => onLoadPage(page, index), [onLoadPage, page]);
  const pagePositionKey = positionKey === null ? null : `${positionKey}:${page}`;
  if (!sheet) return <View style={styles.root} />;
  const numbers = new Intl.NumberFormat(i18n.language);
  const counted = (key: "rows" | "columns", value: number) =>
    t(`panels.file.preview.table.${key}`, { count: value, formatted: numbers.format(value) });
  const status = [
    t("panels.file.preview.sheet.position", { page: page + 1, total: count }),
    counted("rows", sheet.rowCount),
    counted("columns", sheet.columns),
    formatFileSize(props.sizeBytes),
  ].join(" · ");
  return (
    <View style={styles.root}>
      <View style={styles.sheetBar}>
        <Button
          variant="ghost"
          size="sm"
          leftIcon={ChevronLeft}
          accessibilityLabel={t("panels.file.preview.sheet.previous")}
          disabled={page === 0}
          onPress={handlePrevious}
        />
        <View style={styles.picker}>
          <DropdownMenu>
            <DropdownTrigger
              size="sm"
              accessibilityRole="button"
              accessibilityLabel={`${t("panels.file.preview.sheet.picker")}: ${sheetName(page)}`}
              testID="ods-sheet-picker"
            >
              {sheetName(page)}
            </DropdownTrigger>
            <DropdownMenuContent
              side="bottom"
              align="start"
              width={220}
              scrollable
              sheetTitle={t("panels.file.preview.sheet.picker")}
            >
              {sheetIndexes.map((index) => (
                <SheetOption
                  key={index}
                  index={index}
                  label={sheetName(index)}
                  selected={index === page}
                  onSelect={selectPage}
                />
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </View>
        <Button
          variant="ghost"
          size="sm"
          leftIcon={ChevronRight}
          accessibilityLabel={t("panels.file.preview.sheet.next")}
          disabled={page + 1 === count}
          onPress={handleNext}
        />
      </View>
      <Text
        style={styles.status}
        role="status"
        testID="ods-sheet-status"
        dataSet={copyText === undefined ? undefined : COPY_READY}
      >
        {status}
      </Text>
      {copyAsked && copyText === undefined ? (
        <Text style={styles.status} role="status" testID="ods-sheet-copy-preparing">
          {t("panels.file.preview.sheet.copyPreparing")}
        </Text>
      ) : null}
      <PreviewNotice>
        {sheet.truncated
          ? t("panels.file.preview.sheet.noticeLimited")
          : t("panels.file.preview.sheet.notice")}
      </PreviewNotice>
      {sheet.rowCount === 0 ? (
        <View style={styles.empty}>
          <Text style={styles.status}>
            {sheet.truncated
              ? t("panels.file.preview.sheet.valuesBeyond")
              : t("panels.file.preview.sheet.empty")}
          </Text>
        </View>
      ) : (
        <PreviewPositionKey.Provider value={pagePositionKey}>
          <ThemedVirtualTable
            key={page}
            name={`${props.name}: ${sheetName(page)}`}
            count={sheet.rowCount}
            columns={sheet.columns}
            rowIndexes={sheet.rowIndexes}
            columnIndexes={sheet.columnIndexes}
            onCopyAll={copyAll}
            getRows={getRows}
            loadPage={loadPage}
          />
        </PreviewPositionKey.Provider>
      )}
    </View>
  );
}

const COPY_READY = { copyReady: "true" } as const;

const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, minHeight: 0 },
  sheetBar: {
    flexDirection: "row",
    alignItems: "center",
    height: 40,
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  picker: { flex: 1, alignItems: "flex-start" },
  status: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    fontVariant: ["tabular-nums"],
  },
  empty: { flex: 1, padding: theme.spacing[6] },
}));
