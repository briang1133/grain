import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { MIGRATIONS } from "./migrations/index.ts";
import {
  checksum,
  MigrationError,
  runMigrations,
  validateMigrations,
  type Migration,
  type SqlClient,
} from "./runner.ts";

let db: PGlite;
let client: SqlClient;

beforeEach(async () => {
  db = new PGlite();
  client = {
    query: async <T>(text: string, params?: unknown[]) => {
      // PGlite runs one statement per query() with parameters; multi-statement SQL goes to exec().
      if (params === undefined && text.includes(";")) {
        await db.exec(text);
        return { rows: [] as T[] };
      }
      const result = await db.query<T>(text, params);
      return { rows: result.rows };
    },
  };
});

const tables = async () =>
  (
    await db.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'grain' order by table_name",
    )
  ).rows.map((r) => r.table_name);

describe("runMigrations", () => {
  it("creates the issue and event tables on a fresh database", async () => {
    expect(await runMigrations(client, MIGRATIONS)).toEqual({
      applied: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17],
      version: 17,
    });
    expect(await tables()).toEqual([
      "agent_question",
      "agent_run",
      "data_diff",
      "deployment",
      "document_draft",
      "epic",
      "event",
      "finding",
      "finding_fix",
      "gate",
      "issue",
      "pull_request",
      "risk_score",
      "schema_migrations",
      "test_result",
      "user_preference",
    ]);
  });

  it("applies nothing the second time", async () => {
    await runMigrations(client, MIGRATIONS);
    expect(await runMigrations(client, MIGRATIONS)).toEqual({ applied: [], version: 17 });
  });

  it("refuses to run when an applied migration was edited", async () => {
    await runMigrations(client, MIGRATIONS);
    const edited = [{ ...MIGRATIONS[0]!, sql: `${MIGRATIONS[0]!.sql}\n-- edited` }, ...MIGRATIONS.slice(1)];
    await expect(runMigrations(client, edited)).rejects.toThrow("was changed after it was applied");
  });

  it("refuses to run when the database is newer than the build", async () => {
    const extra: Migration = {
      id: MIGRATIONS.length + 1,
      name: "later",
      sql: "create table grain.later (id int);",
    };
    await runMigrations(client, [...MIGRATIONS, extra]);
    await expect(runMigrations(client, MIGRATIONS)).rejects.toThrow("which this build does not know");
  });

  it("rolls back a failing migration and records nothing for it", async () => {
    const broken: Migration = {
      id: MIGRATIONS.length + 1,
      name: "broken",
      sql: "create table grain.half (id int); select 1/0;",
    };
    await expect(runMigrations(client, [...MIGRATIONS, broken])).rejects.toThrow(MigrationError);
    expect(await tables()).not.toContain("half");
    const { rows } = await db.query<{ id: number }>("select id from grain.schema_migrations order by id");
    expect(rows.map((r) => r.id)).toEqual(MIGRATIONS.map((m) => m.id));
  });

  it("records a checksum for each applied migration", async () => {
    await runMigrations(client, MIGRATIONS);
    const { rows } = await db.query<{ checksum: string }>(
      "select checksum from grain.schema_migrations order by id",
    );
    expect(rows.map((r) => r.checksum)).toEqual(MIGRATIONS.map((m) => checksum(m.sql)));
  });
});

describe("validateMigrations", () => {
  it("rejects gaps in numbering", () => {
    expect(() => validateMigrations([{ id: 2, name: "x", sql: "" }])).toThrow("without gaps");
  });
});

describe("issue and event tables", () => {
  beforeEach(async () => {
    await runMigrations(client, MIGRATIONS);
  });

  const addIssue = () =>
    db.query<{ id: number; stage: string; risk_tier: string }>(
      "insert into grain.issue (title, kind, analytics_repo, created_by) values ('Weekly claims mart', 'model', 'acme/analytics', 'ana@example.com') returning id, stage, risk_tier",
    );

  it("starts issues in the inbox at high risk", async () => {
    const { rows } = await addIssue();
    expect(rows[0]).toMatchObject({ stage: "inbox", risk_tier: "high" });
  });

  it("rejects unknown kinds and stages", async () => {
    await expect(
      db.query("insert into grain.issue (title, kind, analytics_repo) values ('x', 'notebook', 'a/b')"),
    ).rejects.toThrow();
    await expect(
      db.query(
        "insert into grain.issue (title, kind, stage, analytics_repo) values ('x', 'model', 'shipping', 'a/b')",
      ),
    ).rejects.toThrow();
  });

  it("keeps the audit log append-only", async () => {
    const issue = (await addIssue()).rows[0]!;
    await db.query(
      "insert into grain.event (issue_id, actor_type, actor, type, payload) values ($1, 'user', 'ana@example.com', 'issue_created', '{}')",
      [issue.id],
    );
    await expect(db.query("update grain.event set actor = 'someone else'")).rejects.toThrow("append-only");
    await expect(db.query("delete from grain.event")).rejects.toThrow("append-only");
    await expect(db.query("truncate grain.event")).rejects.toThrow("append-only");
    const { rows } = await db.query<{ n: number }>("select count(*)::int as n from grain.event");
    expect(rows[0]!.n).toBe(1);
  });
});
