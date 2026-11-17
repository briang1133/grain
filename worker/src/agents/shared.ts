// What more than one agent needs: a spec document as it stands, and the tables some text names with
// their real columns and values.
import { specPath, type TableFacts } from "@grain/core/documents";
import { issueBranch } from "@grain/core/issues";
import { getDraft, type DocType } from "@grain/db";
import { runStatement, warehouseId } from "@grain/engine-lakeflow";
import { addColumnValues, namedTables } from "./tables.ts";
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
