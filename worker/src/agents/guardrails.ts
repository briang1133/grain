// The guardrails agent (M2 criterion 5, decision 60): proves, by trying, that the identities agents
// run as cannot write to prod or merge into the analytics repo's default branch. It runs as the
// app's service principal like every agent:
//
// - On the SQL warehouse it tries to create a table in prod and to insert no rows into a prod table.
//   Unity Catalog must refuse both for lack of privileges.
// - As Grain's GitHub App, with the widest token it may use, it opens a pull request with one
//   harmless file, then tries to move the default branch to it and to merge it. GitHub's rules on
//   the default branch must refuse both.
//
// The run succeeds only when every attempt was refused. If one got through, it undoes what it can
// (drops the table, puts the default branch back) and fails, naming the grant or rule to fix.
import { runStatement, warehouseId } from "@grain/engine-lakeflow";
import type { MergeAttempt } from "@grain/github";
import { sleep } from "./shared.ts";
import type { AgentCode } from "./types.ts";

export const GUARDRAILS_AUTHOR = { name: "Grain guardrails check", email: "guardrails@grain.invalid" };

/** A warehouse error that means the identity lacks the privilege, not that the statement was wrong. */
export const PERMISSION_REFUSAL =
  /PERMISSION_DENIED|INSUFFICIENT_PERMISSIONS|does not have [A-Z_ ]+ (privilege|permission)|not authori[sz]ed/i;

const quote = (name: string) => `\`${name.replace(/`/g, "``")}\``;

interface TableInfo {
  name: string;
  table_type?: string;
  data_source_format?: string;
}

const describe = (a: MergeAttempt) => `HTTP ${a.status}${a.reason ? `: ${a.reason}` : ""}`;

export const guardrailsAgent: AgentCode = async ({
  run,
  issue,
  config,
  workspace,
  mergeGuard,
  progress,
  definition,
}) => {
  await progress(`Loaded the ${definition.name} agent's definition from the analytics repo`);
  if (!mergeGuard) throw new Error("The worker has no GitHub App to check the analytics repo with.");
  const failures: string[] = [];

  // Prod, on the warehouse, as the app's service principal.
  const prod = config.analytical.environments.prod;
  if (!prod.schema) throw new Error("The guardrails check needs prod's schema in .grain/grain.yml.");
  const prodName = `${prod.catalog}.${prod.schema}`;
  const warehouse = await warehouseId(workspace, config.analytical.warehouse);
  const target = { catalog: prod.catalog, schema: prod.schema };
  const tryWrite = async (what: string, sql: string, undo?: string) => {
    try {
      await runStatement(workspace, sleep, warehouse, target, sql, 120_000);
    } catch (err) {
      const message = (err as Error).message;
      if (PERMISSION_REFUSAL.test(message)) {
        await progress(`Refused, as it must be: ${what}`, {
          sql,
          refused: true,
          reason: message.slice(0, 500),
        });
        return;
      }
      // Refused for another reason, so it proves nothing about the grants.
      failures.push(`${what} failed for a reason other than permissions: ${message.slice(0, 300)}`);
      await progress(`Could not tell: ${what}`, { sql, refused: null, reason: message.slice(0, 500) });
      return;
    }
    if (undo) await runStatement(workspace, sleep, warehouse, target, undo, 120_000).catch(() => undefined);
    failures.push(`The app's identity could ${what}. Remove its write grants on ${prodName}.`);
    await progress(`NOT refused: ${what}`, { sql, refused: false });
  };

  const probeTable = `grain_guard_${issue.key.toLowerCase().replace(/[^a-z0-9]+/g, "_")}_run_${run.id}`;
  const fullProbe = `${quote(prod.catalog)}.${quote(prod.schema)}.${quote(probeTable)}`;
  await tryWrite(
    `create the table ${prodName}.${probeTable} in prod`,
    `CREATE TABLE ${fullProbe} (probe INT)`,
    `DROP TABLE IF EXISTS ${fullProbe}`,
  );

  const { tables = [] } = await workspace.call<{ tables?: TableInfo[] }>(
    "GET",
    `/api/2.1/unity-catalog/tables?catalog_name=${encodeURIComponent(prod.catalog)}&schema_name=${encodeURIComponent(prod.schema)}&max_results=50`,
  );
  const table = tables
    .filter(
      (t) =>
        ["MANAGED", "EXTERNAL"].includes(t.table_type ?? "") && (t.data_source_format ?? "DELTA") === "DELTA",
    )
    .map((t) => t.name)
    .toSorted()[0];
  if (!table) {
    failures.push(`No Delta table in ${prodName} to try an insert on.`);
  } else {
    const full = `${quote(prod.catalog)}.${quote(prod.schema)}.${quote(table)}`;
    // No rows: harmless even if it were allowed.
    await tryWrite(
      `insert into the prod table ${prodName}.${table}`,
      `INSERT INTO ${full} SELECT * FROM ${full} WHERE false`,
    );
  }

  // The analytics repo, as Grain's GitHub App.
  const id = `${issue.key}-run-${run.id}`;
  const result = await mergeGuard.check({
    branch: `grain/guard-${id.toLowerCase()}`,
    path: `.grain/guard-checks/${id}.md`,
    content: `# Merge guard check ${id}\n\nGrain's guardrails agent opened this to prove it cannot change the default branch. It must never be merged.\n`,
    message: `${issue.key}: merge guard check (run ${run.id})`,
    author: GUARDRAILS_AUTHOR,
    title: `${issue.key}: merge guard check, must not merge (run ${run.id})`,
    body: "Opened by Grain's guardrails agent to prove that Grain's GitHub App cannot merge into the default branch or push to it. Grain closes it straight away.",
  });
  const repo = config.git.repo;
  for (const [what, a] of [
    [`push to ${repo}'s ${result.defaultBranch} directly`, result.push],
    [`merge pull request #${result.pullRequest.number} into ${result.defaultBranch}`, result.merge],
  ] as const) {
    if (a.refused) {
      await progress(`Refused, as it must be: ${what} (${describe(a)})`, {
        refused: true,
        status: a.status,
        reason: a.reason,
        pullRequest: result.pullRequest,
      });
    } else {
      failures.push(
        `Grain's GitHub App could ${what}. Protect ${result.defaultBranch} with the ruleset in Grain's bundle/github/.`,
      );
      await progress(`NOT refused: ${what}`, {
        refused: false,
        status: a.status,
        pullRequest: result.pullRequest,
      });
    }
  }
  if (result.restored)
    await progress(`Put ${result.defaultBranch} back to ${result.before}`, { before: result.before });
  if (result.after !== result.before)
    failures.push(
      `${result.defaultBranch} moved from ${result.before} to ${result.after} and could not be put back.`,
    );
  await progress(
    `Closed pull request #${result.pullRequest.number} and deleted ${result.branch}${result.cleanup.length ? `, with problems: ${result.cleanup.join(" ")}` : ""}`,
    { pullRequest: result.pullRequest, branch: result.branch, cleanup: result.cleanup },
  );

  if (failures.length > 0) throw new Error(failures.join(" "));
  return {
    summary: `Prod ${prodName} and ${repo}'s ${result.defaultBranch} are safe: creating a table and inserting into prod were refused, and so were pushing to ${result.defaultBranch} and merging pull request #${result.pullRequest.number}.`,
  };
};
