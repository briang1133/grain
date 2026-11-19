// What more than one agent needs: a spec document as it stands, and the tables some text names with
// their real columns and values.
import { compileTestStatement, specPath, type TableFacts } from "@grain/core/documents";
import type { ModelLayout } from "@grain/core";
import { issueBranch } from "@grain/core/issues";
import { getDraft, type DocType } from "@grain/db";
import { runStatement, warehouseId } from "@grain/engine-lakeflow";
import { addColumnValues, namedTables } from "./tables.ts";
import { WorkspaceError } from "../workspace.ts";
import type { AgentContext } from "./types.ts";

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface CurrentDocument {
  path: string;
  /** The Markdown, or "" when there is none yet. */
  markdown: string;
  /** The draft's version, or 0 when there is no draft: what a save is made against. */
  version: number;
  /** The Git blob a new draft is based on. */
  baseBlobSha: string | null;
  /** Where it came from, in words, for the progress log. */
  source: string;
}

/** A spec document as it stands: the saved draft, else the file on the issue's branch, else nothing. */
export async function currentDocument(
  ctx: Pick<AgentContext, "issue" | "config" | "db" | "specs">,
  type: DocType,
): Promise<CurrentDocument> {
  const name = type.toUpperCase();
  const path = specPath(ctx.config.paths.specs, ctx.issue.key, type);
  const draft = await getDraft(ctx.db, ctx.issue.id, type);
  if (draft) {
    return {
      path,
      markdown: draft.content,
      version: draft.version,
      baseBlobSha: draft.baseBlobSha,
      source: `the ${name} draft (version ${draft.version})`,
    };
  }
  const git = await ctx.specs.readFile(path, ctx.issue.branch ?? issueBranch(ctx.issue.key));
  if (git)
    return {
      path,
      markdown: git.content,
      version: 0,
      baseBlobSha: git.sha,
      source: `${path} on the issue's branch`,
    };
  return { path, markdown: "", version: 0, baseBlobSha: null, source: `no ${name} yet` };
}

/**
 * The tables some text names, with their columns from Unity Catalog and the values of their short
 * text columns from the SQL warehouse (decisions 48 and 50). Reports what it found.
 */
export async function tableFacts(
  ctx: Pick<AgentContext, "workspace" | "config" | "progress">,
  texts: string[],
): Promise<TableFacts[]> {
  const { workspace, config, progress } = ctx;
  const tables = await namedTables(workspace, config, texts);
  if (tables.length === 0) return tables;
  let valued = 0;
  try {
    const id = await warehouseId(workspace, config.analytical.warehouse);
    // Table names are full, so the default schema only has to be one the agents may use.
    const prod = config.analytical.environments.prod;
    valued = await addColumnValues(
      {
        query: async (sql) =>
          (
            await runStatement(
              workspace,
              sleep,
              id,
              { catalog: prod.catalog, schema: prod.schema ?? "default" },
              sql,
              120_000,
            )
          ).rows,
      },
      tables,
    );
  } catch {
    // No warehouse for the agents: work from names alone.
  }
  await progress(
    `Looked up ${tables.map((t) => t.name).join(", ")} in Unity Catalog${valued > 0 ? `, with the values of ${valued} short text ${valued === 1 ? "column" : "columns"}` : ""}`,
    { tables: tables.map((t) => t.name), valuedColumns: valued },
  );
  return tables;
}

/**
 * Compile each test the layouts carry on the SQL warehouse (decision 52). Returns a problem per test
 * that does not compile; returns nothing when the warehouse cannot be reached, so drafting goes on.
 */
export async function compileLayoutTests(
  ctx: Pick<AgentContext, "workspace" | "config">,
  layouts: ModelLayout[],
): Promise<string[]> {
  const tests = layouts.flatMap((l) => l.tests.filter((t) => t.sql.trim()).map((t) => ({ l, t })));
  if (tests.length === 0) return [];
  let id: string;
  try {
    id = await warehouseId(ctx.workspace, ctx.config.analytical.warehouse);
  } catch {
    return [];
  }
  const prod = ctx.config.analytical.environments.prod;
  const problems: string[] = [];
  for (const { l, t } of tests) {
    try {
      await runStatement(
        ctx.workspace,
        sleep,
        id,
        { catalog: prod.catalog, schema: prod.schema ?? "default" },
        compileTestStatement(l, t.sql),
        60_000,
      );
    } catch (err) {
      const message = (err as Error).message.trim().split("\n")[0]!.slice(0, 300);
      problems.push(`${l.name} test ${t.name} does not compile: ${message}`);
    }
  }
  return problems;
}

/** Create a dev schema unless it exists. Only ever called for a per-issue dev schema. */
export async function ensureDevSchema(
  workspace: AgentContext["workspace"],
  target: { catalog: string; schema: string },
  comment: string,
): Promise<void> {
  try {
    await workspace.call("POST", "/api/2.1/unity-catalog/schemas", {
      catalog_name: target.catalog,
      name: target.schema,
      comment,
    });
  } catch (err) {
    if (!(err instanceof WorkspaceError && (err.status === 409 || err.code === "SCHEMA_ALREADY_EXISTS")))
      throw err;
  }
}
