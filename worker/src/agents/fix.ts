// The fix agent (issue #32): applies the findings the Verify gates left, one at a time, so changes do
// not collide (docs/product.md). Each finding becomes at most one small commit on the issue's branch,
// by "Grain fix agent"; the agent rereads the file before each one, so a finding whose text an earlier
// fix already changed is found where it moved, or skipped when it is gone.
//
// The model proposes the change; Grain checks it before committing: a few lines around the finding,
// Grain's marker lines untouched, and, for a model's files, a query that still compiles with the
// layout's exact columns and tests that still compile. What fails the checks twice is skipped with
// the reason. Every finding ends applied or skipped, with an audit event. The agent does not build or
// run anything that writes: the test agent reruns the dev pipeline from the branch, and the gates
// after the tests wait until they pass on the fixed code.
import { randomBytes } from "node:crypto";
import { devSchemaFor, loadSkills, type ModelLayout } from "@grain/core";
import {
  checkColumns,
  checkQuery,
  compileTestStatement,
  fixPrompt,
  layoutBlocks,
  locateFinding,
  parseTrd,
  readFixReply,
} from "@grain/core/documents";
import { issueBranch } from "@grain/core/issues";
import { gateApproved, openFindings, recordFindingFix, type OpenFinding } from "@grain/db";
import { parseTests, runStatement, warehouseId } from "@grain/engine-lakeflow";
import { queryIn } from "./build.ts";
import { currentDocument, sleep } from "./shared.ts";
import type { AgentCode } from "./types.ts";

/** Who the fix agent's commits are by. The GitHub App commits them; this names the agent. */
export const FIX_AUTHOR = { name: "Grain fix agent", email: "fix-agent@grain.invalid" };
const ATTEMPTS = 2;
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** Each test's name and requirement, which a fix must leave as they are. */
const testNames = (tests: { name: string; requirement: string }[]) =>
  tests.map((t) => `${t.name}:${t.requirement}`).join(",");
const where = (f: OpenFinding) => `${f.path}:${f.line ?? "?"} (${f.rule})`;

export const fixAgent: AgentCode = async (ctx) => {
  const { issue, config, db, model, progress, definition, workspace } = ctx;
  await progress(`Loaded the ${definition.name} agent's definition from the analytics repo`);
  if (!model)
    throw new Error(
      "No model is configured for the app, so the fix agent cannot change the code. See Setup.",
    );
  if (!(await gateApproved(db, issue.id, "approve_design"))) {
    throw new Error(
      "The design is not approved. The fix agent changes what was built from an approved design.",
    );
  }
  const open = await openFindings(db, issue.id);
  if (open.length === 0) {
    throw new Error(
      "There is nothing to fix: no check since the latest build has findings left open. Check the standards first.",
    );
  }
  const gates = [...new Set(open.map((f) => f.gate))];
  await progress(`${count(open.length, "finding", "findings")} to handle, from ${gates.join(", ")}`, {
    findings: open.map((f) => f.id),
  });

  const trdDoc = await currentDocument(ctx, "trd");
  const layouts = new Map<string, ModelLayout>();
  for (const b of layoutBlocks(parseTrd(trdDoc.markdown).trd.changes)) {
    if (b.layout) layouts.set(b.layout.name, b.layout);
  }
  // The rules' own words, so the model reads what a standards finding cites.
  const rules = new Map<string, string>();
  for (const s of (await loadSkills(ctx.repo)).skills) {
    for (const r of s.rules) rules.set(`${s.name}/${r.id}`, [r.title, r.text].filter(Boolean).join(". "));
  }

  const branch = issue.branch ?? issueBranch(issue.key);
  const dev = devSchemaFor(config.analytical.environments, issue.key);
  let warehouse: string | null = null;
  const run = async (sql: string) => {
    warehouse ??= await warehouseId(workspace, config.analytical.warehouse);
    return runStatement(workspace, sleep, warehouse, dev, sql, 120_000);
  };

  /** What is wrong with a model's file after the change, checked on the warehouse; none for other files. */
  const check = async (f: OpenFinding, before: string, after: string): Promise<string[]> => {
    const layout = layouts.get(f.assetName);
    if (!layout) return [];
    if (f.path === `${config.paths.pipelines}/${layout.name}.sql`) {
      const query = queryIn(after);
      if (!query) return ["The model's query is no longer between its -- grain:query markers."];
      const problems = checkQuery(query);
      if (problems.length > 0) return problems;
      try {
        const shape = await run(`SELECT * FROM (\n${query}\n) AS grain_check LIMIT 0`);
        return checkColumns(
          layout,
          shape.columns.map((name, i) => ({ name, type: shape.types[i] ?? "" })),
        );
      } catch (err) {
        return [`The query does not compile: ${(err as Error).message.split("\n")[0]}`];
      }
    }
    if (f.path === `${config.paths.model_tests}/${layout.name}.sql`) {
      const was = parseTests(before).tests;
      const now = parseTests(after);
      if (now.problems.length > 0) return now.problems.map((p) => `Line ${p.line}: ${p.message}.`);
      if (testNames(was) !== testNames(now.tests))
        return ["The tests file must keep the same tests, with the same names and requirements."];
      const problems: string[] = [];
      for (const t of now.tests) {
        if (!t.sql || was.find((w) => w.name === t.name)?.sql === t.sql) continue;
        try {
          await run(compileTestStatement(layout, t.sql));
        } catch (err) {
          problems.push(`The test ${t.name} does not compile: ${(err as Error).message.split("\n")[0]}`);
        }
      }
      return problems;
    }
    return [];
  };

  const applied: string[] = [];
  const skipped: string[] = [];
  const skip = async (f: OpenFinding, why: string) => {
    await recordFindingFix(db, {
      findingId: f.id,
      agentRunId: ctx.run.id,
      issueId: issue.id,
      agent: definition.name,
      outcome: "skipped",
      commitSha: null,
      detail: why,
    });
    skipped.push(`${where(f)}: ${why}`);
    await progress(`${where(f)}: skipped. ${why}`, { finding: f.id });
  };

  for (const f of open) {
    const file = await ctx.specs.readFile(f.path, branch);
    if (!file) {
      await skip(f, `${f.path} is not on ${branch}.`);
      continue;
    }
    const line = locateFinding(file.content, f.line, f.quote);
    if (line === null) {
      await skip(f, "The text it quotes is no longer in the file; an earlier change already resolved it.");
      continue;
    }
    let feedback: string[] = [];
    let result: { content: string; start: number; end: number; added: number } | { skip: string } | null =
      null;
    for (let attempt = 1; attempt <= ATTEMPTS && !result; attempt++) {
      const reply = await model.complete(
        fixPrompt(
          {
            model: f.assetName,
            path: f.path,
            content: file.content,
            line,
            rule: f.rule,
            quote: f.quote,
            message: f.message,
            fix: f.fix,
            ruleText: rules.get(f.rule) ?? "",
            feedback,
          },
          randomBytes(9).toString("hex"),
        ),
      );
      const read = readFixReply(reply.text, file.content, line);
      if (!read.ok) {
        feedback = [read.error];
      } else if (read.skip !== null) {
        result = { skip: read.skip };
      } else {
        const problems = await check(f, file.content, read.content);
        if (problems.length === 0)
          result = { content: read.content, start: read.start, end: read.end, added: read.added };
        else feedback = problems;
      }
      if (!result)
        await progress(`${where(f)}: attempt ${attempt} cannot be used: ${feedback.slice(0, 2).join(" ")}`, {
          finding: f.id,
          model: reply.model,
          attempt,
          problems: feedback,
        });
    }
    if (!result) {
      await skip(f, `No usable change after ${ATTEMPTS} tries: ${feedback.join(" ")}`);
      continue;
    }
    if ("skip" in result) {
      await skip(f, `The model changed nothing: ${result.skip}`);
      continue;
    }
    const written = await ctx.specs.writeFile({
      path: f.path,
      branch,
      content: result.content,
      message: `Fix ${f.rule} at ${f.path}:${line} (${issue.key})`,
      author: FIX_AUTHOR,
      sha: file.sha,
    });
    if (written.state !== "committed") {
      await skip(f, `${f.path} changed on ${branch} while the agent was fixing it.`);
      continue;
    }
    const detail = `Replaced ${count(result.end - result.start + 1, "line", "lines")} (${result.start} to ${result.end}) with ${result.added} in ${written.commitSha.slice(0, 7)}.`;
    await recordFindingFix(db, {
      findingId: f.id,
      agentRunId: ctx.run.id,
      issueId: issue.id,
      agent: definition.name,
      outcome: "applied",
      commitSha: written.commitSha,
      detail,
    });
    applied.push(where(f));
    await progress(`${where(f)}: fixed. ${detail}`, { finding: f.id, commit: written.commitSha });
  }

  const head =
    applied.length === 0
      ? `Applied none of ${count(open.length, "finding", "findings")} on ${branch}.`
      : `Applied ${applied.length} of ${count(open.length, "finding", "findings")} on ${branch}, one commit each; run the tests again, then the gates after them.`;
  return {
    summary: `${head}${skipped.length > 0 ? ` Skipped ${skipped.length}: ${skipped.slice(0, 2).join(" ")}${skipped.length > 2 ? " …" : ""}` : ""}`,
  };
};
