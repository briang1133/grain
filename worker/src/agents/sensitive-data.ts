// The sensitive data scan (M5 task 7, decision 91): a Verify gate after the data diff. For each
// changed model on the issue's branch it reads the pipeline file and, in the issue's dev schema, the
// first rows the build made, and records a finding for each column whose name or values look like
// personal data in a model not marked confidential or restricted. Plain rules, no model; it reads and
// never writes. A finding is the scan's result, not its failure: the run succeeds and the evidence
// waits until a build scans clean.
import {
  devSchemaFor,
  scanModelFile,
  SCAN_ROWS,
  sensitiveFindings,
  SENSITIVE_RULES,
  valueChecks,
  valueScanStatement,
} from "@grain/core";
import { layoutBlocks, parseTrd } from "@grain/core/documents";
import { issueBranch } from "@grain/core/issues";
import { evidenceRuns, gateApproved, recordFindings, type NewFinding } from "@grain/db";
import { parseModel, runStatement, warehouseId } from "@grain/engine-lakeflow";
import { currentDocument, sleep } from "./shared.ts";
import type { AgentCode } from "./types.ts";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const sensitiveDataAgent: AgentCode = async (ctx) => {
  const { issue, config, db, progress, definition, workspace } = ctx;
  await progress(`Loaded the ${definition.name} agent's definition from the analytics repo`);
  if (!(await gateApproved(db, issue.id, "approve_design"))) {
    throw new Error("The design is not approved. The scan checks what was built from an approved design.");
  }
  const ready = await evidenceRuns(db, issue.id, "the sensitive data is scanned");
  if (!ready.ok) throw new Error(ready.reason);

  const trdDoc = await currentDocument(ctx, "trd");
  const names = layoutBlocks(parseTrd(trdDoc.markdown).trd.changes).flatMap((b) =>
    b.layout ? [b.layout.name] : [],
  );
  const branch = issue.branch ?? issueBranch(issue.key);
  const dev = devSchemaFor(config.analytical.environments, issue.key);
  let warehouse: string | null = null;

  const found: NewFinding[] = [];
  const scannedFiles: string[] = [];
  for (const name of names) {
    const path = `${config.paths.pipelines}/${name}.sql`;
    const file = await ctx.specs.readFile(path, branch);
    const parsed = file ? parseModel(file.content) : null;
    if (!file || !parsed) throw new Error(`${path} is not on ${branch}. Build with the agent first.`);
    scannedFiles.push(path);
    const model = scanModelFile(name, path, file.content, parsed.columns);
    const checks = valueChecks(model);
    let hits: Record<string, number> = {};
    let scanned = 0;
    if (checks.length > 0) {
      warehouse ??= await warehouseId(workspace, config.analytical.warehouse);
      const res = await runStatement(
        workspace,
        sleep,
        warehouse,
        dev,
        valueScanStatement({ catalog: dev.catalog, schema: dev.schema, name }, checks),
        10 * 60_000,
      );
      const row = res.rows[0] ?? [];
      scanned = Number(row[0] ?? 0);
      hits = Object.fromEntries(checks.map((c, i) => [c.alias, Number(row[i + 1] ?? 0)]));
    }
    const findings = sensitiveFindings(model, checks, hits, scanned);
    await progress(
      findings.length > 0
        ? `${name}: ${count(findings.length, "column looks", "columns look")} like personal data, and the model is ${model.sensitivity ?? "not marked"}`
        : model.sensitivity === "confidential" || model.sensitivity === "restricted"
          ? `${name}: marked ${model.sensitivity}, so its columns are declared`
          : `${name}: no column looks like personal data${checks.length > 0 ? ` in ${scanned.toLocaleString("en-US")} rows scanned` : ""}`,
      { model: name, sensitivity: model.sensitivity, scanned, findings: findings.map((f) => f.rule) },
    );
    found.push(...findings.map((f) => ({ assetKind: "model" as const, assetName: name, ...f })));
  }

  await recordFindings(db, {
    agentRunId: ctx.run.id,
    issueId: issue.id,
    agent: definition.name,
    gate: "sensitive_data",
    findings: found,
    outcome: {
      branch,
      files: scannedFiles,
      rules: SENSITIVE_RULES.map((r) => r.id),
      rows: SCAN_ROWS,
    },
  });

  if (names.length === 0)
    return { summary: "The approved TRD changes no models, so there is nothing to scan." };
  if (found.length === 0)
    return {
      summary: `No column in ${count(names.length, "model", "models")} (${names.join(", ")}) looks like personal data that is not marked sensitive.`,
    };
  return {
    summary: `${count(found.length, "column looks", "columns look")} like personal data in a model not marked confidential or restricted: ${found
      .slice(0, 3)
      .map((f) => `${f.path}:${f.line} (${f.rule})`)
      .join(", ")}${found.length > 3 ? " …" : ""}. The evidence waits until a build scans clean.`,
  };
};
