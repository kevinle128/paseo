// Ported from t3code (MIT), apps/web/src/components/files/binaryPreviewProtocol.ts (SQLite parts) @ 5769aab5. See ../LICENSE.t3code
import type { Method } from "../worker-rpc";

/** Rows per page, as t3code. */
export const SQLITE_PAGE_SIZE = 50;
/** A database with more tables than this does not open. */
export const SQLITE_MAX_TABLES = 100;
/** A table shows at most this many columns. */
export const SQLITE_MAX_COLUMNS = 50;
/** Characters of one cell, and of a table or column name when the viewer shows it. */
export const SQLITE_CELL_MAX_CHARS = 1_024;

/** The text cut to `SQLITE_CELL_MAX_CHARS` characters (code points, so no half pair). */
export function cutSqliteText(text: string): string {
  if (text.length <= SQLITE_CELL_MAX_CHARS) return text;
  return Array.from(text).slice(0, SQLITE_CELL_MAX_CHARS).join("");
}

export interface SqliteTable {
  readonly name: string;
  /** Rows of the table, or null when counting them failed (a damaged table). */
  readonly count: number | null;
}

export interface SqliteRows {
  readonly table: string;
  readonly page: number;
  readonly columns: string[];
  /** Cell text: NULL, the value as text (max 1,024 characters), or "[blob: N bytes]". */
  readonly rows: string[][];
}

export interface SqliteOpenInput {
  /** The database file. The window transfers it. */
  readonly bytes: ArrayBuffer;
  /** Absolute URL of the shipped `sql-wasm.js`. */
  readonly sqlJsScriptUrl: string;
  /** Absolute URL of the shipped `sql-wasm.wasm`. */
  readonly wasmUrl: string;
}

export interface SqliteRowsInput {
  readonly table: string;
  readonly page: number;
}

export interface SqliteMethods {
  readonly open: Method<SqliteOpenInput, { readonly tables: SqliteTable[] }>;
  readonly rows: Method<SqliteRowsInput, SqliteRows>;
}
