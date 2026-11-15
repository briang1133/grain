// Applies Grain's Lakebase migrations (issue #7).
//
// Migrations are numbered, applied in order, each in its own transaction, and recorded with a
// checksum in grain.schema_migrations. An applied migration must never change: a checksum
// mismatch stops the run. A Postgres advisory lock makes concurrent app instances wait for each
// other instead of racing.
import { createHash } from "node:crypto";

export interface Migration {
  id: number;
  name: string;
  sql: string;
}

/** One database connection. Transactions need every statement on the same connection. */
export interface SqlClient {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export interface MigrationResult {
  /** Ids applied by this run, in order. */
  applied: number[];
  /** The database's version after the run. */
  version: number;
}

export class MigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MigrationError";
  }
}

/** Arbitrary but fixed: identifies Grain's migration lock among other advisory locks. */
const LOCK_KEY = 4_727_246_101;

export const checksum = (sql: string) => createHash("sha256").update(sql).digest("hex");

export function validateMigrations(migrations: Migration[]): void {
  migrations.forEach((m, index) => {
    if (m.id !== index + 1) {
      throw new MigrationError(
        `Migrations must be numbered 1, 2, 3… without gaps; found ${m.id} at position ${index + 1}.`,
      );
    }
    if (!/^[a-z0-9_]+$/.test(m.name))
      throw new MigrationError(`Migration ${m.id} has an invalid name "${m.name}".`);
  });
}

export async function runMigrations(client: SqlClient, migrations: Migration[]): Promise<MigrationResult> {
  validateMigrations(migrations);
  await client.query("select pg_advisory_lock($1)", [LOCK_KEY]);
  try {
    await client.query("create schema if not exists grain");
    await client.query(`create table if not exists grain.schema_migrations (
      id integer primary key,
      name text not null,
      checksum text not null,
      applied_at timestamptz not null default now()
    )`);

    const { rows } = await client.query<{ id: number; name: string; checksum: string }>(
      "select id, name, checksum from grain.schema_migrations order by id",
    );
    const known = new Map(migrations.map((m) => [m.id, m]));
    for (const row of rows) {
      const migration = known.get(row.id);
      if (!migration) {
        throw new MigrationError(
          `The database has migration ${row.id} (${row.name}), which this build does not know. Deploy a newer build.`,
        );
      }
      if (row.checksum !== checksum(migration.sql)) {
        throw new MigrationError(
          `Migration ${row.id} (${row.name}) was changed after it was applied. Add a new migration instead.`,
        );
      }
    }

    const done = new Set(rows.map((r) => r.id));
    const applied: number[] = [];
    for (const migration of migrations) {
      if (done.has(migration.id)) continue;
      await client.query("begin");
      try {
        await client.query(migration.sql);
        await client.query("insert into grain.schema_migrations (id, name, checksum) values ($1, $2, $3)", [
          migration.id,
          migration.name,
          checksum(migration.sql),
        ]);
        await client.query("commit");
      } catch (err) {
        await client.query("rollback");
        throw new MigrationError(
          `Migration ${migration.id} (${migration.name}) failed: ${(err as Error).message}`,
        );
      }
      applied.push(migration.id);
    }
    return { applied, version: migrations.length };
  } finally {
    await client.query("select pg_advisory_unlock($1)", [LOCK_KEY]);
  }
}
