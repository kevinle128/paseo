import { afterEach, describe, expect, it } from "vitest";
import { commands } from "vitest/browser";
import { previewEngineUrl } from "@/file-preview/engines/engine-url";
import { ensurePreviewEngines, loadSqlJs } from "@/file-preview/engines/preview-engines";
import { PreviewError } from "../preview-failure";
import { createWorkerClient } from "../worker-rpc";
import type { SqliteMethods } from "./sqlite-protocol";

declare module "vitest/browser" {
  interface BrowserCommands {
    blockRequests(fragment: string): Promise<void>;
    unblockRequests(): Promise<void>;
  }
}

afterEach(async () => {
  await commands.unblockRequests();
});

async function databaseBytes(sql: string): Promise<Uint8Array> {
  const SQL = await loadSqlJs();
  const database = new SQL.Database();
  database.run(sql);
  const exported = database.export();
  database.close();
  return exported;
}

/** A new copy for every call: a transferred buffer is detached in the sender. */
async function openInput(bytes: Uint8Array, attempt: number) {
  const engines = await ensurePreviewEngines();
  const script = engines.urls.sqljsScript;
  const folder = script.slice(0, script.lastIndexOf("/") + 1);
  const absolute = (url: string) => new URL(url, location.href).href;
  const copy = bytes.slice();
  return {
    input: {
      bytes: copy.buffer,
      sqlJsScriptUrl: absolute(previewEngineUrl(script, attempt)),
      wasmUrl: absolute(previewEngineUrl(`${folder}sql-wasm.wasm`, attempt)),
    },
    transfer: [copy.buffer],
    workerUrl: previewEngineUrl(engines.urls.sqliteWorker, attempt),
  };
}

type Client = ReturnType<typeof createWorkerClient<SqliteMethods>>;

async function withOpenDatabase<T>(bytes: Uint8Array, run: (client: Client) => Promise<T>) {
  const { input, transfer, workerUrl } = await openInput(bytes, 0);
  const client = createWorkerClient<SqliteMethods>(new Worker(workerUrl));
  try {
    await client.call("open", input, { transfer });
    return await run(client);
  } finally {
    client.close();
  }
}

describe("the SQLite worker", () => {
  it("lists tables with their row counts and skips internal and virtual tables", async () => {
    const bytes = await databaseBytes(`
      CREATE TABLE b (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT);
      INSERT INTO b (name) VALUES ('x'), ('y');
      CREATE TABLE a (n INTEGER);
      CREATE VIEW w AS SELECT * FROM b;
      CREATE VIRTUAL TABLE v USING fts3(x);
    `);
    const { input, transfer, workerUrl } = await openInput(bytes, 0);
    const client = createWorkerClient<SqliteMethods>(new Worker(workerUrl));
    try {
      const { tables } = await client.call("open", input, { transfer });

      // The FTS3 shadow tables are ordinary tables and stay listed, as in t3code.
      expect(tables.slice(0, 2)).toEqual([
        { name: "a", count: 0 },
        { name: "b", count: 2 },
      ]);
      const names = tables.map((table) => table.name);
      expect(names).not.toContain("v");
      expect(names).not.toContain("w");
      expect(names.filter((name) => name.startsWith("sqlite_"))).toEqual([]);
    } finally {
      client.close();
    }
  }, 30_000);

  it("does not list a virtual table whose stored SQL is spelled to dodge a text match", async () => {
    const bytes = await databaseBytes(`
      CREATE TABLE plain (n INTEGER);
      CREATE VIRTUAL TABLE f USING fts4(body);
      PRAGMA writable_schema=ON;
      UPDATE sqlite_schema SET sql = 'CREATE  VIRTUAL TABLE f USING fts4(body)' WHERE name = 'f';
      PRAGMA writable_schema=OFF;
    `);
    const { input, transfer, workerUrl } = await openInput(bytes, 0);
    const client = createWorkerClient<SqliteMethods>(new Worker(workerUrl));
    try {
      const { tables } = await client.call("open", input, { transfer });

      const names = tables.map((table) => table.name);
      expect(names).toContain("plain");
      expect(names).not.toContain("f");
      await expect(client.call("rows", { table: "f", page: 0 })).rejects.toMatchObject({
        code: "tableUnavailable",
      });
    } finally {
      client.close();
    }
  }, 30_000);

  it("lists a user table that is named like the table list function", async () => {
    const bytes = await databaseBytes(`
      CREATE TABLE pragma_table_list (id INTEGER);
      INSERT INTO pragma_table_list VALUES (1);
      CREATE TABLE other (n INTEGER);
    `);
    const { input, transfer, workerUrl } = await openInput(bytes, 0);
    const client = createWorkerClient<SqliteMethods>(new Worker(workerUrl));
    try {
      const { tables } = await client.call("open", input, { transfer });
      expect(tables).toEqual([
        { name: "other", count: 0 },
        { name: "pragma_table_list", count: 1 },
      ]);
    } finally {
      client.close();
    }
  }, 30_000);

  it("lists a table that cannot be counted with an unknown count", async () => {
    const bytes = await databaseBytes(`
      CREATE TABLE good (n INTEGER);
      INSERT INTO good VALUES (1);
      CREATE TABLE zbad (n INTEGER);
      INSERT INTO zbad VALUES (1);
      CREATE INDEX zbad_index ON zbad (n);
      PRAGMA writable_schema=ON;
      UPDATE sqlite_schema SET rootpage = (SELECT rootpage FROM sqlite_schema WHERE name = 'zbad_index') WHERE name = 'zbad';
      PRAGMA writable_schema=OFF;
    `);
    const { input, transfer, workerUrl } = await openInput(bytes, 0);
    const client = createWorkerClient<SqliteMethods>(new Worker(workerUrl));
    try {
      const { tables } = await client.call("open", input, { transfer });

      expect(tables).toEqual([
        { name: "good", count: 1 },
        { name: "zbad", count: null },
      ]);
    } finally {
      client.close();
    }
  }, 30_000);

  it("pages 50 rows at a time", async () => {
    const bytes = await databaseBytes(`
      CREATE TABLE t (n INTEGER);
      WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 120)
      INSERT INTO t SELECT n FROM seq;
    `);
    await withOpenDatabase(bytes, async (client) => {
      const first = await client.call("rows", { table: "t", page: 0 });
      const third = await client.call("rows", { table: "t", page: 2 });
      const beyond = await client.call("rows", { table: "t", page: 3 });

      expect(first.rows).toHaveLength(50);
      expect(first.rows[0]).toEqual(["1"]);
      expect(third.rows).toHaveLength(20);
      expect(third.rows[0]).toEqual(["101"]);
      expect(beyond.rows).toEqual([]);
    });
  }, 30_000);

  it("shows NULL, cuts long text, and describes blobs", async () => {
    const bytes = await databaseBytes(`
      CREATE TABLE t (a, b, c, d);
      INSERT INTO t VALUES (NULL, '${"x".repeat(2000)}', X'01', zeroblob(3));
    `);
    await withOpenDatabase(bytes, async (client) => {
      const { rows } = await client.call("rows", { table: "t", page: 0 });

      expect(rows).toEqual([["NULL", "x".repeat(1024), "[blob: 1 byte]", "[blob: 3 bytes]"]]);
    });
  }, 30_000);

  it("lists generated columns and at most 50 columns", async () => {
    const wide = Array.from({ length: 60 }, (_, index) => `c${index} INTEGER`).join(", ");
    const bytes = await databaseBytes(`
      CREATE TABLE sqliteData (price INTEGER, quantity INTEGER, total INTEGER GENERATED ALWAYS AS (price * quantity) STORED, doubled INTEGER GENERATED ALWAYS AS (price * 2) VIRTUAL);
      INSERT INTO sqliteData (price, quantity) VALUES (7, 3);
      CREATE TABLE wide (${wide});
    `);
    await withOpenDatabase(bytes, async (client) => {
      const generated = await client.call("rows", { table: "sqliteData", page: 0 });
      const limited = await client.call("rows", { table: "wide", page: 0 });

      expect(generated.columns).toEqual(["price", "quantity", "total", "doubled"]);
      expect(generated.rows).toEqual([["7", "3", "21", "14"]]);
      expect(limited.columns).toHaveLength(50);
    });
  }, 30_000);

  it("refuses more than 100 tables", async () => {
    const sql = Array.from({ length: 101 }, (_, index) => `CREATE TABLE t${index} (x);`).join("");
    const { input, transfer, workerUrl } = await openInput(await databaseBytes(sql), 0);
    const client = createWorkerClient<SqliteMethods>(new Worker(workerUrl));
    try {
      const opened = client.call("open", input, { transfer });

      await expect(opened).rejects.toBeInstanceOf(PreviewError);
      await expect(opened).rejects.toMatchObject({ code: "databaseTooManyTables" });
    } finally {
      client.close();
    }
  }, 30_000);

  it("rejects an unknown table or page and keeps serving the known ones", async () => {
    const bytes = await databaseBytes(`
      CREATE TABLE t (n INTEGER);
      INSERT INTO t VALUES (1);
      CREATE TABLE "odd""name" (n INTEGER);
      INSERT INTO "odd""name" VALUES (2);
    `);
    await withOpenDatabase(bytes, async (client) => {
      for (const input of [
        { table: "nope", page: 0 },
        { table: "t; DELETE FROM t", page: 0 },
        { table: "t", page: -1 },
      ]) {
        await expect(client.call("rows", input)).rejects.toMatchObject({
          code: "tableUnavailable",
        });
      }

      expect((await client.call("rows", { table: "t", page: 0 })).rows).toEqual([["1"]]);
      expect((await client.call("rows", { table: 'odd"name', page: 0 })).rows).toEqual([["2"]]);
    });
  }, 30_000);

  it("reports bytes that are not a database", async () => {
    const bytes = crypto.getRandomValues(new Uint8Array(4096));
    const { input, transfer, workerUrl } = await openInput(bytes, 0);
    const client = createWorkerClient<SqliteMethods>(new Worker(workerUrl));
    try {
      await expect(client.call("open", input, { transfer })).rejects.toThrow(/not a database/);
    } finally {
      client.close();
    }
  }, 30_000);

  it("reports an engine that cannot load, and opens the same database on a new attempt", async () => {
    const bytes = await databaseBytes("CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (1);");
    const blocked = await openInput(bytes, 1);
    await commands.blockRequests(blocked.input.wasmUrl.slice(location.origin.length));
    const failing = createWorkerClient<SqliteMethods>(new Worker(blocked.workerUrl));
    try {
      const opened = failing.call("open", blocked.input, { transfer: blocked.transfer });

      await expect(opened).rejects.toMatchObject({ code: "engineUnreadable" });
    } finally {
      failing.close();
      await commands.unblockRequests();
    }

    const recovered = await openInput(bytes, 2);
    const client = createWorkerClient<SqliteMethods>(new Worker(recovered.workerUrl));
    try {
      const { tables } = await client.call("open", recovered.input, {
        transfer: recovered.transfer,
      });

      expect(tables).toEqual([{ name: "t", count: 1 }]);
    } finally {
      client.close();
    }
  }, 30_000);
});
