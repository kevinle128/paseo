// Ported from t3code (MIT), apps/web/src/components/files/AttachmentFilePreview.browser.test.tsx (orders table, :168-170) @ 5769aab5. See ../../../src/file-panels/preview/LICENSE.t3code
import { createRequire } from "node:module";
import type { SqlJsStatic } from "../../../src/file-preview/engines/preview-engine-types";

// sql.js has no type package here. In Node it finds its WASM next to its main file.
const initSqlJs = createRequire(__filename)("sql.js") as (config?: object) => Promise<SqlJsStatic>;

async function exportDatabase(sql: string): Promise<Uint8Array> {
  const SQL = await initSqlJs();
  const database = new SQL.Database();
  database.run(sql);
  const exported = database.export();
  database.close();
  return exported;
}

/** Tables `lines` (1..lineCount), `sqliteData` (stored and virtual generated columns) and `zzInventory`. */
export function ordersDatabase(lineCount = 120): Promise<Uint8Array> {
  return exportDatabase(`
    CREATE TABLE lines (n INTEGER);
    WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < ${lineCount})
    INSERT INTO lines SELECT n FROM seq;
    CREATE TABLE sqliteData (price INTEGER, quantity INTEGER, total INTEGER GENERATED ALWAYS AS (price * quantity) STORED, doubled INTEGER GENERATED ALWAYS AS (price * 2) VIRTUAL);
    INSERT INTO sqliteData (price, quantity) VALUES (7, 3);
    CREATE TABLE zzInventory (stock INTEGER);
    INSERT INTO zzInventory VALUES (42);
  `);
}

/** A 51 MiB database: over the 50 MiB read cap. */
export function largeDatabase(note: string): Promise<Uint8Array> {
  return exportDatabase(`
    CREATE TABLE big (b BLOB, note TEXT);
    INSERT INTO big VALUES (zeroblob(53477376), '${note}');
  `);
}

/**
 * 4,096 bytes with the Berkeley DB btree magic at offset 12. It has NUL bytes, so the daemon reads
 * it as binary, and no SQLite header, so the daemon types it as an unknown binary.
 */
export function nonSqliteDb(): Uint8Array {
  const bytes = new Uint8Array(4096);
  new DataView(bytes.buffer).setUint32(12, 0x00053162, false);
  return bytes;
}
