// The SQL box on the Verify page (M2, decision 65): a person runs one read-only query against the
// issue's dev schema or prod, on the SQL warehouse in `.grain/grain.yml`, and sees up to MAX_ROWS rows.
// It runs as the app's service principal, whose grants already keep it out of prod writes; the
// statement check below keeps the box to reading as well. Every query, and its outcome, is written to
// the audit log with the person who ran it.
import type { Application, NextFunction, Request, Response } from "express";
import { devSchemaFor, prodLocation, type GrainConfig } from "@grain/core";
import { parseIssueKey } from "@grain/core/issues";
import { getIssue, recordEvent, type SqlClient } from "@grain/db";
import { BodyError, requestJson, signedInUser } from "./identity.ts";

export const MAX_ROWS = 200;
export const MAX_STATEMENT = 20_000;
const MAX_CELL = 1000;

export interface QueryResult {
  columns: string[];
  rows: (string | null)[][];
}

export interface SqlApiDeps {
  db: SqlClient;
  databaseReady: () => boolean;
  /** The analytics repo's config, or why there is none. */
  config: () => Promise<{ ok: true; config: GrainConfig } | { ok: false; reason: string }>;
  /** Run one statement on the named warehouse with this catalog and schema as the defaults. */
  run: (
    warehouse: string,
    target: { catalog: string; schema: string | null },
    statement: string,
    rowLimit: number,
  ) => Promise<QueryResult>;
}

const READ_START = new Set(["select", "with", "show", "describe", "desc", "explain"]);
const WRITES = new Set([
  "insert",
  "update",
  "delete",
  "merge",
  "create",
  "drop",
  "alter",
  "truncate",
  "grant",
  "revoke",
  "replace",
  "copy",
  "optimize",
  "vacuum",
  "refresh",
  "call",
  "set",
  "reset",
  "use",
  "msck",
  "cache",
  "uncache",
  "restore",
  "comment",
  "analyze",
  "execute",
  "declare",
  "put",
  "get",
  "remove",
  "list",
  "install",
  "sync",
  "undrop",
  "repair",
]);

/** The statement without comments and with every literal and quoted name blanked out. */
function bare(sql: string): string | null {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    const next = sql[i + 1];
    if (c === "-" && next === "-") {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end;
      out += " ";
    } else if (c === "/" && next === "*") {
      const end = sql.indexOf("*/", i + 2);
      if (end === -1) return null;
      i = end + 2;
      out += " ";
    } else if (c === "'" || c === '"' || c === "`") {
      let j = i + 1;
      while (j < sql.length && sql[j] !== c) j += sql[j] === "\\" ? 2 : 1;
      if (j >= sql.length) return null;
      i = j + 1;
      out += " x ";
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/**
 * Why the statement may not run in the SQL box, or null when it may: one statement that only reads.
 * The warehouse's grants are the real guard; this keeps the box from writing even where they allow it.
 */
export function readOnlyRefusal(sql: string): string | null {
  if (!sql.trim()) return "Write a query first.";
  if (sql.length > MAX_STATEMENT) return `The query is longer than ${MAX_STATEMENT} characters.`;
  const text = bare(sql);
  if (text === null) return "The query has an unclosed quote or comment.";
  const body = text.trim().replace(/;\s*$/, "");
  if (body.includes(";")) return "Run one statement at a time.";
  const words = body.toLowerCase().match(/[a-z_][a-z0-9_]*/g) ?? [];
  if (!words[0] || !READ_START.has(words[0])) {
    return "The SQL box only reads: start with SELECT, WITH, SHOW, DESCRIBE or EXPLAIN.";
  }
  const write = words.find((w) => WRITES.has(w));
  if (write) return `The SQL box only reads, and this query uses ${write.toUpperCase()}.`;
  return null;
}

export function registerSqlRoutes(app: Application, deps: SqlApiDeps): void {
  app.post("/api/issues/:key/sql", (req: Request, res: Response, next: NextFunction) => {
    const user = signedInUser(req.headers);
    if (!user) {
      res.status(401).json({ error: "Not signed in through the workspace." });
      return;
    }
    if (!deps.databaseReady()) {
      res.status(503).json({ error: "The app database is not ready. Setup shows why." });
      return;
    }
    const id = parseIssueKey(String(req.params.key ?? ""));
    if (id === null) {
      res.status(404).json({ error: "No such issue." });
      return;
    }
    void (async () => {
      const issue = await getIssue(deps.db, id);
      if (!issue) {
        res.status(404).json({ error: "No such issue." });
        return;
      }
      const body = (await requestJson(req)) as { target?: unknown; statement?: unknown } | null;
      const target = body?.target;
      const statement = typeof body?.statement === "string" ? body.statement : "";
      if (target !== "dev" && target !== "prod") {
        res.status(400).json({ error: "target must be dev or prod." });
        return;
      }
      const refusal = readOnlyRefusal(statement);
      if (refusal) {
        res.status(400).json({ error: refusal });
        return;
      }
      const config = await deps.config();
      if (!config.ok) {
        res.status(409).json({ error: `The analytics repo's .grain/grain.yml is ${config.reason}.` });
        return;
      }
      const { environments, warehouse } = config.config.analytical;
      const where = target === "dev" ? devSchemaFor(environments, issue.key) : prodLocation(environments);
      const location = where.schema ? `${where.catalog}.${where.schema}` : where.catalog;
      const audit = (payload: Record<string, unknown>) =>
        recordEvent(deps.db, {
          issueId: id,
          actorType: "user",
          actor: user,
          type: "sql.queried",
          payload: { target, location, statement: statement.slice(0, 4000), ...payload },
        });
      const started = Date.now();
      try {
        const result = await deps.run(warehouse, where, statement, MAX_ROWS + 1);
        const truncated = result.rows.length > MAX_ROWS;
        const rows = result.rows
          .slice(0, MAX_ROWS)
          .map((row) => row.map((v) => (v === null ? null : String(v).slice(0, MAX_CELL))));
        const ms = Date.now() - started;
        await audit({ ok: true, rows: rows.length, truncated, ms });
        res.json({ target, location, columns: result.columns, rows, truncated, ms });
      } catch (err) {
        const message = (err as Error).message || "The query failed.";
        await audit({ ok: false, error: message.slice(0, 1000) });
        res.status(422).json({ error: message, location });
      }
    })().catch((err: unknown) => {
      if (err instanceof BodyError) res.status(err.status).json({ error: err.message });
      else next(err);
    });
  });
}
