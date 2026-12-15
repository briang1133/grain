// Bring the Lakebase schema up to date at startup (and again later, if that failed). Any failure,
// including not reaching Lakebase at all, becomes a status that /api/hello reports, never a crash:
// an app that exits during its health check leaves no page to show what went wrong. On the dev
// workspace this happened when the Lakebase compute was disabled while the app was idle.
import { runMigrations, type Migration, type SqlClient } from "@grain/db";
import type { DatabaseStatus } from "./hello.ts";

/** A pooled connection: the migrations hold an advisory lock on one session. */
export interface PooledConnection extends SqlClient {
  release(): void;
}

export async function migrateDatabase(
  connect: () => Promise<PooledConnection>,
  migrations: Migration[],
  log: Pick<Console, "log" | "error"> = console,
): Promise<DatabaseStatus> {
  let connection: PooledConnection;
  try {
    connection = await connect();
  } catch (err) {
    log.error("[grain] could not reach Lakebase:", err);
    return { state: "failed", error: `Could not reach Lakebase: ${(err as Error).message}` };
  }
  try {
    const result = await runMigrations(connection, migrations);
    log.log(`[grain] database at version ${result.version}; applied ${JSON.stringify(result.applied)}`);
    return { state: "ready", version: result.version };
  } catch (err) {
    log.error("[grain] database migration failed:", err);
    return { state: "failed", error: (err as Error).message };
  } finally {
    connection.release();
  }
}
