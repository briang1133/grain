import { PGlite } from "@electric-sql/pglite";
import { MIGRATIONS } from "@grain/db";
import { describe, expect, it, vi } from "vitest";
import { migrateDatabase, type PooledConnection } from "./database-startup.ts";

const quiet = { log: vi.fn(), error: vi.fn() };

function pglite(): { connection: PooledConnection; released: () => number } {
  const db = new PGlite();
  let released = 0;
  return {
    connection: {
      query: async <T>(text: string, params?: unknown[]) => {
        if (params === undefined && text.includes(";")) {
          await db.exec(text);
          return { rows: [] as T[] };
        }
        return { rows: (await db.query<T>(text, params)).rows };
      },
      release: () => void released++,
    },
    released: () => released,
  };
}

describe("migrateDatabase", () => {
  it("brings the schema up to date and gives the connection back", async () => {
    const { connection, released } = pglite();
    expect(await migrateDatabase(async () => connection, MIGRATIONS, quiet)).toEqual({
      state: "ready",
      version: MIGRATIONS.at(-1)!.id,
    });
    expect(released()).toBe(1);
  });

  it("reports a Lakebase it cannot reach instead of throwing, so the app keeps running", async () => {
    const disabled = Object.assign(
      new Error("The endpoint has been disabled. Enable it using the API and retry."),
      { code: "28000" },
    );
    expect(
      await migrateDatabase(
        async () => {
          throw disabled;
        },
        MIGRATIONS,
        quiet,
      ),
    ).toEqual({
      state: "failed",
      error: "Could not reach Lakebase: The endpoint has been disabled. Enable it using the API and retry.",
    });
    expect(quiet.error).toHaveBeenCalledWith("[grain] could not reach Lakebase:", disabled);
  });

  it("reports a failed migration and still gives the connection back", async () => {
    const { connection, released } = pglite();
    const broken = {
      ...connection,
      query: async () => Promise.reject(new Error("permission denied for database")),
    };
    expect(await migrateDatabase(async () => broken, MIGRATIONS, quiet)).toEqual({
      state: "failed",
      error: "permission denied for database",
    });
    expect(released()).toBe(1);
  });

  it("succeeds on a later try once Lakebase is back", async () => {
    const { connection } = pglite();
    let up = false;
    const connect = async () => {
      if (!up) throw new Error("The endpoint has been disabled.");
      return connection;
    };
    expect((await migrateDatabase(connect, MIGRATIONS, quiet)).state).toBe("failed");
    up = true;
    expect((await migrateDatabase(connect, MIGRATIONS, quiet)).state).toBe("ready");
  });
});
