/*! Ported from t3code (MIT), apps/web/src/components/files/binaryPreview.worker.ts (SQLite parts) @ 5769aab5. See ../LICENSE.t3code */
import type {
  SqlJsDatabase,
  SqlJsStatic,
} from "../../../file-preview/engines/preview-engine-types";
import { PreviewError } from "../preview-failure";
import { serveWorker, type WorkerScope } from "../worker-rpc";
import {
  SQLITE_CELL_MAX_CHARS,
  SQLITE_MAX_COLUMNS,
  SQLITE_MAX_TABLES,
  SQLITE_PAGE_SIZE,
  type SqliteMethods,
  type SqliteOpenInput,
  type SqliteRows,
  type SqliteTable,
} from "./sqlite-protocol";

// sql.js is a UMD file that defines `initSqlJs` as a global only in a classic scope, so this worker
// is a classic script that imports the shipped copy instead of bundling it.
declare function importScripts(...urls: string[]): void;
declare const initSqlJs:
  | ((config: { locateFile: (file: string) => string }) => Promise<SqlJsStatic>)
  | undefined;

let sqlJs: Promise<SqlJsStatic> | null = null;
let database: SqlJsDatabase | null = null;
let tables: string[] = [];

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Loads sql.js once per worker. A failed load is kept: Try again starts a new worker. */
function loadSqlJs(input: SqliteOpenInput): Promise<SqlJsStatic> {
  sqlJs ??= Promise.resolve().then(() => {
    importScripts(input.sqlJsScriptUrl);
    if (typeof initSqlJs !== "function") throw new PreviewError("engineUnreadable");
    return initSqlJs({ locateFile: () => input.wasmUrl });
  });
  return sqlJs;
}

async function openDatabase(input: SqliteOpenInput): Promise<SqliteTable[]> {
  const SQL = await loadSqlJs(input).catch(() => {
    throw new PreviewError("engineUnreadable");
  });
  database?.close();
  database = null;
  tables = [];
  const opened = new SQL.Database(new Uint8Array(input.bytes));
  database = opened;
  opened.run("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;");
  // PRAGMA table_list reads the real schema, so a virtual table is typed 'virtual' however its
  // CREATE text is spelled, and a virtual table would run its module on count and table_xinfo. The
  // statement form is used because a user table may be named like the table-valued function.
  const encoder = new TextEncoder();
  const byteOrder = (left: string, right: string) => {
    const a = encoder.encode(left);
    const b = encoder.encode(right);
    for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
      if (a[index] !== b[index]) return (a[index] ?? 0) - (b[index] ?? 0);
    }
    return a.length - b.length;
  };
  // Columns: schema, name, type, ncol, wr, strict.
  tables = (opened.exec("PRAGMA main.table_list")[0]?.values ?? [])
    .filter(
      (row) => (row[2] === "table" || row[2] === "shadow") && !String(row[1]).startsWith("sqlite_"),
    )
    .map((row) => String(row[1]))
    .sort(byteOrder);
  if (tables.length > SQLITE_MAX_TABLES) throw new PreviewError("databaseTooManyTables");
  return tables.map((name) => ({ name, count: countRows(opened, name) }));
}

/** A table that cannot be counted is listed with an unknown count and does not fail the open. */
function countRows(opened: SqlJsDatabase, name: string): number | null {
  try {
    return Number(opened.exec(`SELECT count(*) FROM ${quote(name)}`)[0]?.values[0]?.[0] ?? 0);
  } catch {
    return null;
  }
}

function readRows(table: string, page: number): SqliteRows {
  if (!database || !tables.includes(table) || !Number.isSafeInteger(page) || page < 0) {
    throw new PreviewError("tableUnavailable");
  }
  const columns =
    database
      .exec(`PRAGMA table_xinfo(${quote(table)})`)[0]
      ?.values.filter((row) => row[6] !== 1)
      .map((row) => String(row[1]))
      .slice(0, SQLITE_MAX_COLUMNS) ?? [];
  const fields = columns.map((name) => {
    const field = quote(name);
    return `CASE WHEN typeof(${field}) = 'blob' THEN '[blob: ' || length(${field}) || CASE length(${field}) WHEN 1 THEN ' byte]' ELSE ' bytes]' END ELSE substr(CAST(${field} AS TEXT), 1, ${SQLITE_CELL_MAX_CHARS}) END`;
  });
  const result = database.exec(
    `SELECT ${fields.join(",")} FROM ${quote(table)} LIMIT ${SQLITE_PAGE_SIZE} OFFSET ${page * SQLITE_PAGE_SIZE}`,
  )[0];
  return {
    table,
    page,
    columns,
    rows:
      result?.values.map((row) => row.map((cell) => (cell === null ? "NULL" : String(cell)))) ?? [],
  };
}

serveWorker<SqliteMethods>(globalThis as unknown as WorkerScope, {
  open: async (input) => ({ tables: await openDatabase(input) }),
  rows: ({ table, page }) => readRows(table, page),
});
