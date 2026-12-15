// The standards agent (issue #32): checks each changed model's files on the issue's branch against
// the team's standards, the rules in the skills under `.grain/skills/` on the analytics repo's
// default branch, and records what departs from them as findings for the fix agent. It reads and
// never writes code: no commit, no build, nothing in the warehouse.
//
// The model reads the rules and the files and reports findings; Grain keeps only those that cite a
// rule that exists, in a file the model was shown, with a quote that is on the line it names. A
// finding is the agent's result, not its failure: the run succeeds and its summary leads with them.
import { randomBytes } from "node:crypto";
import { loadSkills, SKILLS_DIR, type Finding, type StandardsFile } from "@grain/core";
import { layoutBlocks, parseTrd, readStandardsReply, standardsPrompt } from "@grain/core/documents";
import { issueBranch } from "@grain/core/issues";
import { gateApproved, recordFindings, standardsGateRefusal, type NewFinding } from "@grain/db";
import { currentDocument } from "./shared.ts";
import type { AgentCode } from "./types.ts";

const ATTEMPTS = 2;
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const standardsAgent: AgentCode = async (ctx) => {
  const { issue, config, db, model, progress, definition } = ctx;
  await progress(`Loaded the ${definition.name} agent's definition from the analytics repo`);
  if (!model)
    throw new Error(
      "No model is configured for the app, so the standards agent cannot read the code. See Setup.",
    );
  if (!(await gateApproved(db, issue.id, "approve_design"))) {
    throw new Error(
      "The design is not approved. The standards agent checks what was built from an approved design.",
    );
  }
  const refusal = await standardsGateRefusal(db, issue.id);
  if (refusal) throw new Error(refusal);

  const loaded = await loadSkills(ctx.repo);
  for (const p of loaded.problems) await progress(`Skill ${p.skill}: ${p.message}`);
  const skills = loaded.skills.filter((s) => s.rules.length > 0);
  if (skills.length === 0) {
    throw new Error(
      `There are no standards to check against: add a skill with at least one rule ("## <rule-id>: <title>") under ${SKILLS_DIR}/ on the analytics repo's default branch.`,
    );
  }
  const ruleCount = skills.reduce((n, s) => n + s.rules.length, 0);
  await progress(
    `Loaded ${count(ruleCount, "rule", "rules")} from ${skills.map((s) => s.name).join(", ")} on the default branch`,
    { skills: skills.map((s) => ({ name: s.name, rules: s.rules.map((r) => r.id) })) },
  );

  const trdDoc = await currentDocument(ctx, "trd");
  const blocks = layoutBlocks(parseTrd(trdDoc.markdown).trd.changes);
  if (blocks.length === 0) throw new Error("The approved TRD has no model layouts to check.");
  const broken = blocks.filter((b) => !b.layout);
  if (broken.length > 0) {
    throw new Error(
      `Model layout ${broken.map((b) => b.index).join(", ")} in the TRD is not valid: ${broken[0]!.problems.join(" ")}`,
    );
  }
  const branch = issue.branch ?? issueBranch(issue.key);

  const found: NewFinding[] = [];
  const checked: string[] = [];
  const dropped: string[] = [];
  for (const { layout } of blocks) {
    const name = layout!.name;
    const paths = [`${config.paths.pipelines}/${name}.sql`, `${config.paths.model_tests}/${name}.sql`];
    const files: StandardsFile[] = [];
    for (const path of paths) {
      const file = await ctx.specs.readFile(path, branch);
      if (file) files.push({ path, content: file.content });
    }
    if (!files.some((f) => f.path === paths[0])) {
      throw new Error(`${paths[0]} is not on ${branch}. Build with the agent first.`);
    }
    checked.push(...files.map((f) => f.path));

    let feedback: string[] = [];
    let findings: Finding[] = [];
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      const reply = await model.complete(
        standardsPrompt({ model: name, files, skills, feedback }, randomBytes(9).toString("hex")),
      );
      const read = readStandardsReply(reply.text, files, skills);
      if (!read.ok) {
        feedback = [read.error];
        await progress(`${name}: the model's reply could not be used: ${read.error}`, { attempt });
        if (attempt === ATTEMPTS)
          throw new Error(`${name}: no usable reply after ${ATTEMPTS} tries: ${read.error}`);
        continue;
      }
      findings = read.findings;
      if (read.problems.length === 0 || attempt === ATTEMPTS) {
        if (read.problems.length > 0) {
          dropped.push(...read.problems.map((p) => `${name}: ${p}`));
          await progress(
            `${name}: left out ${count(read.problems.length, "finding", "findings")} that did not check out: ${read.problems.slice(0, 2).join(" ")}`,
            { model: reply.model, attempt, problems: read.problems },
          );
        }
        break;
      }
      feedback = read.problems;
      await progress(
        `${name}: ${count(read.problems.length, "finding", "findings")} did not check out; asking again`,
        { model: reply.model, attempt, problems: read.problems },
      );
    }
    await progress(
      findings.length === 0
        ? `${name}: ${files.map((f) => f.path).join(" and ")} meet every rule`
        : `${name}: ${count(findings.length, "finding", "findings")} in ${files.map((f) => f.path).join(" and ")}`,
      { findings: findings.map((f) => `${f.path}:${f.line} ${f.rule}`) },
    );
    found.push(...findings.map((f) => ({ assetKind: "model" as const, assetName: name, ...f })));
  }

  await recordFindings(db, {
    agentRunId: ctx.run.id,
    issueId: issue.id,
    agent: definition.name,
    gate: "standards",
    findings: found,
    outcome: {
      branch,
      files: checked,
      skills: skills.map((s) => s.name),
      rules: ruleCount,
      dropped,
    },
  });

  const against = `${count(ruleCount, "rule", "rules")} in ${skills.map((s) => s.name).join(", ")}`;
  if (found.length === 0) {
    return { summary: `${count(checked.length, "file", "files")} on ${branch} meet all ${against}.` };
  }
  const rules = [...new Set(found.map((f) => f.rule))];
  const first = found
    .slice(0, 3)
    .map((f) => `${f.path}:${f.line} (${f.rule}) ${f.message}`)
    .join(" ");
  return {
    summary: `${count(found.length, "finding", "findings")} against ${count(rules.length, "rule", "rules")} (${rules.join(", ")}) in ${count(checked.length, "file", "files")} on ${branch}, checked against ${against}. ${first}${found.length > 3 ? " …" : ""}`,
  };
};
