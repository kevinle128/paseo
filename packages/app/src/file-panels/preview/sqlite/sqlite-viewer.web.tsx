// Ported from t3code (MIT), apps/web/src/components/files/BinaryViewer.tsx (SQLite parts) @ 5769aab5. See ../LICENSE.t3code
/* oxlint-disable react/no-array-index-key -- Rows and columns of an arbitrary table have no stable key; their position is their identity. */
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { SelectField, type SelectFieldOption } from "@/components/ui/select-field";
import { previewEngineUrl } from "@/file-preview/engines/engine-url";
import { ensurePreviewEngines } from "@/file-preview/engines/preview-engines";
import { formatFileSize } from "@/utils/format-file-size";
import { FilePanelLoading } from "../../loading";
import { engineFailure } from "../engine-failure";
import { PreviewFailureView, PreviewNotice } from "../preview-chrome";
import type { PreviewFailure } from "../preview-failure";
import { selectRenderedContentOnSelectAll } from "../select-all.web";
import { startWorker } from "../start-worker.web";
import { CallAbortedError, createWorkerClient, SupersededError } from "../worker-rpc";
import {
  cutSqliteText,
  SQLITE_PAGE_SIZE,
  type SqliteMethods,
  type SqliteRows,
  type SqliteTable,
} from "./sqlite-protocol";

export interface SqliteViewerProps {
  /** The database file, one version. A new object is a new version. */
  readonly bytes: Uint8Array;
  /** The file name, for the table's accessible name. */
  readonly name: string;
  /** Try again number; it goes into every engine URL so a failed fetch is not reused. */
  readonly attempt: number;
  readonly onRetry: () => void;
  /** Shown beside Try again on every failure of the viewer (the panel passes Download). */
  readonly failureActions: ReactNode;
}

interface Selection {
  readonly table: string;
  readonly page: number;
}

type SqliteClient = ReturnType<typeof createWorkerClient<SqliteMethods>>;

/** What the window knows of the database. `tables` of the version before stays while a new one opens. */
type SqliteSession =
  | { readonly status: "opening"; readonly tables: SqliteTable[] | null }
  | { readonly status: "ready"; readonly tables: SqliteTable[]; readonly client: SqliteClient }
  | { readonly status: "failed"; readonly tables: null; readonly failure: PreviewFailure };

type OpenedSession = Exclude<SqliteSession, { status: "opening" }>;

interface RowsOutcome {
  readonly tables: SqliteTable[];
  readonly selection: Selection;
  readonly result: { readonly rows: SqliteRows } | { readonly failure: PreviewFailure };
}

/** A sql.js message can echo an object name from the untrusted file, so it is cut like names. */
function displayFailure(failure: PreviewFailure): PreviewFailure {
  return failure.code ? failure : { ...failure, message: cutSqliteText(failure.message) };
}

function isIgnorableCancel(cause: unknown, signal: AbortSignal): boolean {
  return signal.aborted || cause instanceof CallAbortedError || cause instanceof SupersededError;
}

/**
 * Opens the bytes in a worker of their own and keeps it for the table pages. A new version shows
 * `opening` at once and a late reply for old bytes is never shown. Cleanup drops a pending call and
 * stops the worker.
 */
function useSqliteSession(bytes: Uint8Array, attempt: number): SqliteSession {
  const [opened, setOpened] = useState<{
    bytes: Uint8Array;
    attempt: number;
    session: OpenedSession;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let client: SqliteClient | null = null;
    void (async () => {
      try {
        const engines = await ensurePreviewEngines();
        if (controller.signal.aborted) return;
        const worker = startWorker(previewEngineUrl(engines.urls.sqliteWorker, attempt), {
          type: "classic",
        });
        client = createWorkerClient<SqliteMethods>(worker);
        const script = engines.urls.sqljsScript;
        const folder = script.slice(0, script.lastIndexOf("/") + 1);
        const absolute = (url: string) => new URL(url, location.href).href;
        // The read's buffer may be shared; the worker gets its own copy to take over.
        const copy = bytes.slice();
        const { tables } = await client.call(
          "open",
          {
            bytes: copy.buffer,
            sqlJsScriptUrl: absolute(previewEngineUrl(script, attempt)),
            wasmUrl: absolute(previewEngineUrl(`${folder}sql-wasm.wasm`, attempt)),
          },
          { transfer: [copy.buffer], signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setOpened({ bytes, attempt, session: { status: "ready", tables, client } });
      } catch (cause) {
        if (isIgnorableCancel(cause, controller.signal)) return;
        client?.close();
        const failure = displayFailure(engineFailure(cause));
        setOpened({ bytes, attempt, session: { status: "failed", tables: null, failure } });
      }
    })();
    return () => {
      controller.abort();
      client?.close();
    };
  }, [bytes, attempt]);
  if (opened?.bytes !== bytes || opened.attempt !== attempt) {
    return { status: "opening", tables: opened?.session.tables ?? null };
  }
  return opened.session;
}

/**
 * The table and page to show. The user's last choice stays across a reload while its table still
 * exists and its page is still in range; otherwise the first table opens at page 1, so a database
 * that is written to does not jump back on every change.
 */
function reconcileSelection(
  choice: Selection | null,
  tables: readonly SqliteTable[],
): Selection | null {
  const first = tables[0];
  if (!first) return null;
  const kept = choice ? tables.find((table) => table.name === choice.table) : undefined;
  if (!choice || !kept) return { table: first.name, page: 0 };
  const inRange =
    choice.page === 0 || kept.count === null || choice.page * SQLITE_PAGE_SIZE < kept.count;
  return { table: kept.name, page: inRange ? choice.page : 0 };
}

/**
 * The selection and its setter. A choice that reconciling moved is stored as moved, so a page
 * dropped by a shrunk table does not come back when the table grows again.
 */
function useSelection(
  tables: readonly SqliteTable[] | null,
): [Selection | null, (selection: Selection) => void] {
  const [choice, setChoice] = useState<Selection | null>(null);
  const selection = useMemo(
    () => (tables ? reconcileSelection(choice, tables) : null),
    [choice, tables],
  );
  if (choice && selection && (selection.table !== choice.table || selection.page !== choice.page)) {
    setChoice(selection);
  }
  return [selection, setChoice];
}

/** The rows of the selected page, loaded from the open session. */
function useSqliteRows(
  session: SqliteSession,
  selection: Selection | null,
): { outcome: RowsOutcome | null } {
  const [outcome, setOutcome] = useState<RowsOutcome | null>(null);
  const ready = session.status === "ready" ? session : null;
  const table = selection?.table;
  const page = selection?.page;
  useEffect(() => {
    if (!ready || table === undefined || page === undefined) return;
    const controller = new AbortController();
    const requested = { table, page };
    void (async () => {
      try {
        const rows = await ready.client.call("rows", requested, {
          key: "rows",
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setOutcome({ tables: ready.tables, selection: requested, result: { rows } });
      } catch (cause) {
        if (isIgnorableCancel(cause, controller.signal)) return;
        const failure = displayFailure(engineFailure(cause));
        setOutcome({ tables: ready.tables, selection: requested, result: { failure } });
      }
    })();
    return () => controller.abort();
  }, [ready, table, page]);
  const current =
    outcome &&
    ready &&
    outcome.tables === ready.tables &&
    outcome.selection.table === table &&
    outcome.selection.page === page
      ? outcome
      : null;
  return { outcome: current };
}

export function SqliteViewer(props: SqliteViewerProps): ReactElement {
  const { t, i18n } = useTranslation();
  const session = useSqliteSession(props.bytes, props.attempt);
  const { tables } = session;
  const [selection, setChoice] = useSelection(tables);
  const { outcome } = useSqliteRows(session, selection);
  const numberFormat = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language]);

  const rows = outcome && "rows" in outcome.result ? outcome.result.rows : null;
  let failure: PreviewFailure | null = null;
  if (session.status === "failed") failure = session.failure;
  else if (outcome && "failure" in outcome.result) failure = outcome.result.failure;
  const busy = !failure && !rows && (session.status === "opening" || selection !== null);

  const table = tables?.find((item) => item.name === selection?.table);
  const rowCount = useCallback(
    (count: number | null) =>
      count === null
        ? t("panels.file.preview.sqlite.rowCountUnknown")
        : t("panels.file.preview.sqlite.rowCount", {
            count,
            formatted: numberFormat.format(count),
          }),
    [t, numberFormat],
  );

  let body: ReactNode = (
    <Text style={styles.empty}>{t("panels.file.preview.sqlite.noTables")}</Text>
  );
  if (failure) {
    body = (
      <PreviewFailureView failure={failure} onRetry={props.onRetry}>
        {props.failureActions}
      </PreviewFailureView>
    );
  } else if (busy) {
    body = <FilePanelLoading />;
  } else if (rows) {
    body = <ThemedRowsTable name={props.name} rows={rows} />;
  }

  return (
    <View style={styles.container}>
      {tables && selection && table ? (
        <>
          <SqliteToolbar
            tables={tables}
            selection={selection}
            count={table.count}
            rowsShown={rows?.rows.length ?? 0}
            busy={busy}
            numberFormat={numberFormat}
            rowCount={rowCount}
            onSelect={setChoice}
          />
          <Text style={styles.status} role="status">
            {[
              rowCount(table.count),
              rows
                ? t("panels.file.preview.sqlite.columnCount", {
                    count: rows.columns.length,
                    formatted: numberFormat.format(rows.columns.length),
                  })
                : t("panels.file.preview.sqlite.columnsPending"),
              formatFileSize(props.bytes.byteLength),
            ].join(" · ")}
          </Text>
          <PreviewNotice>{t("panels.file.preview.sqlite.readOnlyNotice")}</PreviewNotice>
        </>
      ) : null}
      <View style={styles.body}>{body}</View>
    </View>
  );
}

interface SqliteToolbarProps {
  readonly tables: readonly SqliteTable[];
  readonly selection: Selection;
  readonly count: number | null;
  /** Rows on the page now; with an unknown count it tells whether a next page may exist. */
  readonly rowsShown: number;
  readonly busy: boolean;
  readonly numberFormat: Intl.NumberFormat;
  readonly rowCount: (count: number | null) => string;
  readonly onSelect: (selection: Selection) => void;
}

function SqliteToolbar({
  tables,
  selection,
  count,
  rowsShown,
  busy,
  numberFormat,
  rowCount,
  onSelect,
}: SqliteToolbarProps): ReactElement {
  const { t } = useTranslation();
  const options = useMemo<SelectFieldOption<string>[]>(
    () =>
      tables.map((item) => ({
        id: item.name,
        value: item.name,
        label: t("panels.file.preview.sqlite.tableOption", {
          name: cutSqliteText(item.name),
          rows: rowCount(item.count),
        }),
      })),
    [tables, t, rowCount],
  );
  const selectedDisplay = useMemo(() => {
    const selected = options.find((option) => option.id === selection.table);
    return selected ? { label: selected.label } : null;
  }, [options, selection.table]);
  const start = selection.page * SQLITE_PAGE_SIZE;
  const { table: selectedTable, page } = selection;
  // A control is disabled while its page loads, which drops its focus. The control the user
  // used gets the focus back when the page is there, unless the user moved the focus meanwhile.
  const toolbarRef = useRef<View>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (busy) return;
    const target = restoreFocus.current;
    restoreFocus.current = null;
    const focused = document.activeElement;
    const focusLost = !focused || focused === document.body;
    if (target?.isConnected && focusLost) target.focus();
  }, [busy]);
  const selectTable = useCallback(
    (name: string) => {
      const toolbar: unknown = toolbarRef.current;
      const trigger =
        toolbar instanceof HTMLElement
          ? toolbar.querySelector<HTMLElement>('[data-testid="sqlite-table-picker"]')
          : null;
      if (name !== selectedTable) restoreFocus.current = trigger;
      onSelect({ table: name, page: 0 });
    },
    [onSelect, selectedTable],
  );
  const turnPage = useCallback(
    (offset: number) => {
      const active = document.activeElement;
      restoreFocus.current = active instanceof HTMLElement ? active : null;
      onSelect({ table: selectedTable, page: page + offset });
    },
    [onSelect, selectedTable, page],
  );
  const previous = useCallback(() => turnPage(-1), [turnPage]);
  const next = useCallback(() => turnPage(1), [turnPage]);
  let range = "";
  if (count === 0) range = t("panels.file.preview.sqlite.noRows");
  else if (count !== null)
    range = t("panels.file.preview.sqlite.rowRange", {
      start: numberFormat.format(start + 1),
      end: numberFormat.format(Math.min(count, start + SQLITE_PAGE_SIZE)),
      total: numberFormat.format(count),
    });
  const hasNext =
    count === null ? rowsShown === SQLITE_PAGE_SIZE : start + SQLITE_PAGE_SIZE < count;
  return (
    <View ref={toolbarRef} style={styles.toolbar}>
      <View style={styles.picker}>
        <SelectField
          label={t("panels.file.preview.sqlite.table")}
          field={false}
          size="sm"
          disabled={busy}
          triggerTestID="sqlite-table-picker"
          value={selection.table}
          options={options}
          selectedDisplay={selectedDisplay}
          placeholder={t("panels.file.preview.sqlite.table")}
          emptyText={t("panels.file.preview.sqlite.noTables")}
          onChange={selectTable}
        />
      </View>
      <Button
        variant="ghost"
        size="sm"
        leftIcon={ChevronLeft}
        accessibilityLabel={t("panels.file.preview.sqlite.previousRows")}
        disabled={busy || selection.page === 0}
        onPress={previous}
      />
      <Text style={styles.range} aria-live="polite">
        {range}
      </Text>
      <Button
        variant="ghost"
        size="sm"
        leftIcon={ChevronRight}
        accessibilityLabel={t("panels.file.preview.sqlite.nextRows")}
        disabled={busy || !hasNext}
        onPress={next}
      />
    </View>
  );
}

interface RowsTableProps {
  readonly name: string;
  readonly rows: SqliteRows;
  readonly borderColor: string;
  readonly headerBackground: string;
  readonly stripeBackground: string;
  readonly textColor: string;
  readonly mutedColor: string;
  readonly fontSize: number;
}

function tableStyles(props: RowsTableProps) {
  const border = `1px solid ${props.borderColor}`;
  return {
    scroll: {
      flex: "1 1 0%",
      minHeight: 0,
      overflow: "auto",
      color: props.textColor,
      fontSize: props.fontSize,
    } satisfies CSSProperties,
    table: {
      minWidth: "100%",
      borderCollapse: "separate",
      borderSpacing: 0,
    } satisfies CSSProperties,
    headerCell: {
      position: "sticky",
      top: 0,
      borderRight: border,
      borderBottom: border,
      backgroundColor: props.headerBackground,
      padding: "8px 12px",
      textAlign: "left",
      fontWeight: 500,
      whiteSpace: "nowrap",
    } satisfies CSSProperties,
    cell: {
      minWidth: 128,
      maxWidth: 320,
      borderRight: border,
      borderBottom: border,
      padding: "6px 12px",
      verticalAlign: "top",
      whiteSpace: "pre-wrap",
      wordBreak: "break-word",
      fontVariantNumeric: "tabular-nums",
    } satisfies CSSProperties,
    stripedRow: { backgroundColor: props.stripeBackground } satisfies CSSProperties,
    empty: { padding: 24, color: props.mutedColor } satisfies CSSProperties,
  };
}

/** The page of rows as a plain table: the cells are text, cut by the worker, so nothing here measures. */
function SqliteRowsTable(props: RowsTableProps): ReactElement {
  const { t } = useTranslation();
  const css = useMemo(() => tableStyles(props), [props]);
  const { rows } = props;
  return (
    <div tabIndex={0} style={css.scroll} onKeyDown={selectRenderedContentOnSelectAll}>
      <table aria-label={`${props.name}: ${cutSqliteText(rows.table)}`} style={css.table}>
        <thead>
          <tr>
            {rows.columns.map((column, index) => (
              <th key={index} scope="col" style={css.headerCell}>
                {cutSqliteText(column)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.rows.map((row, rowIndex) => (
            <tr key={rowIndex} style={rowIndex % 2 === 1 ? css.stripedRow : undefined}>
              {row.map((cell, columnIndex) => (
                <td key={columnIndex} style={css.cell}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.rows.length === 0 ? (
        <p style={css.empty}>{t("panels.file.preview.sqlite.emptyTable")}</p>
      ) : null}
    </div>
  );
}

const ThemedRowsTable = withUnistyles(SqliteRowsTable, (theme) => ({
  borderColor: theme.colors.border,
  headerBackground: theme.colors.surface0,
  stripeBackground: theme.colors.surface1,
  textColor: theme.colors.foreground,
  mutedColor: theme.colors.foregroundMuted,
  fontSize: theme.fontSize.sm,
}));

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, minHeight: 0 },
  body: { flex: 1, minHeight: 0 },
  toolbar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  picker: { flex: 1, minWidth: 128 },
  range: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  status: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  empty: {
    padding: theme.spacing[6],
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
