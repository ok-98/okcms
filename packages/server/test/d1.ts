// D1 stand-in for tests, on Node's built-in SQLite.
import { DatabaseSync } from "node:sqlite";
import { type DB, type DBStatement, SCHEMA_SQL } from "../src/db.ts";

export function createTestDB(): DB & { sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(SCHEMA_SQL);
  const statement = (sql: string, params: unknown[] = []): DBStatement => ({
    bind: (...values) => statement(sql, values),
    first: async <T>() => (sqlite.prepare(sql).get(...(params as never[])) as T | undefined) ?? null,
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...(params as never[])) as T[] }),
    run: async () => sqlite.prepare(sql).run(...(params as never[])),
  });
  return {
    sqlite,
    prepare: (sql) => statement(sql),
    batch: async (stmts) => {
      sqlite.exec("BEGIN");
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        sqlite.exec("COMMIT");
        return out;
      } catch (e) {
        sqlite.exec("ROLLBACK");
        throw e;
      }
    },
  };
}
