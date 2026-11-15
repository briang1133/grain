import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { MIGRATIONS } from "./migrations/index.ts";
import { getTheme, setTheme } from "./preferences.ts";
import { runMigrations, type SqlClient } from "./runner.ts";

let client: SqlClient;

beforeEach(async () => {
  const db = new PGlite();
  client = {
    query: async <T>(text: string, params?: unknown[]) => {
      if (params === undefined && text.includes(";")) {
        await db.exec(text);
        return { rows: [] as T[] };
      }
      return { rows: (await db.query<T>(text, params)).rows };
    },
  };
  await runMigrations(client, MIGRATIONS);
});

describe("theme preference", () => {
  it("follows the system until a user chooses", async () => {
    expect(await getTheme(client, "ana@example.com")).toBe("system");
  });

  it("remembers each user's choice separately", async () => {
    await setTheme(client, "ana@example.com", "light");
    await setTheme(client, "ben@example.com", "dark");
    expect(await getTheme(client, "ana@example.com")).toBe("light");
    expect(await getTheme(client, "ben@example.com")).toBe("dark");
  });

  it("updates an existing choice", async () => {
    await setTheme(client, "ana@example.com", "light");
    await setTheme(client, "ana@example.com", "dark");
    expect(await getTheme(client, "ana@example.com")).toBe("dark");
  });

  it("rejects an unknown theme and a missing identity", async () => {
    await expect(setTheme(client, "ana@example.com", "neon" as never)).rejects.toThrow(
      'Unknown theme "neon"',
    );
    await expect(getTheme(client, "")).rejects.toThrow("signed-in workspace identity");
  });
});
